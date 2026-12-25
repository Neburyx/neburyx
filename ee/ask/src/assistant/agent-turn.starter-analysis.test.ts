import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { judgeSentences } from '@neburyx-kit/grounded-answers';
import { AnalysisRunnerConflictError, STEP_ACTION, type AgentRun } from '@neburyx/ee-assistant-agent';
import { askRunResultSchema, parseAuditDetail, type AskRunResult, type AuditEvent, type ElementRefs, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { checkedTextOf } from '../case-summary/judge.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, heavyResult, ok, rig, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { readAssistantSettings } from './settings.js';
import { productStarterOffer } from './starter-production.js';
import { analysisReadOf } from './starter-read.js';
import { analysisSentenceOf, heldRefsOf } from './starter-turn.js';
import { assembleResults } from './tool-answer.js';

afterAll(removeAskFolders);

const SOURCE = 'demo';
const VIEW = ok('{"route":"view"}');
const view = { name: 'view', args: {} };
const byId = (id = 'A-1') => ({ name: 'byId', args: { id } });
const cycles = (args: Record<string, unknown> = {}) => ({ name: 'find_cycles', args });
const ranking = (args: Record<string, unknown> = { top: 3 }) => ({ name: 'rank_and_group', args });
const answerOn = (text: string, cites: string[]) => ({ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text, cites }] }] } });
const stepsOf = (events: readonly AuditEvent[]) => events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step);

const nodeOf = (stableId: string): GraphNode => ({ ref: { sourceId: SOURCE, entityType: V.anchor, stableId }, display: { title: V.titleOf(stableId), type: V.anchor }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const edgeOf = (stableId: string, from: string, to: string): GraphEdge => ({ ref: { sourceId: SOURCE, type: V.links[0], from: V.anchor, to: V.anchor, stableId }, from: { sourceId: SOURCE, entityType: V.anchor, stableId: from }, to: { sourceId: SOURCE, entityType: V.anchor, stableId: to }, type: V.links[0], direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] });

/** The analysis settings of every turn of this file: the process holds one runner, and other settings are refused. One cycle at most, seven elements at most. */
const ENV = { NEBURYX_ASSISTANT_ANALYSIS_MAX_CYCLES: '1', NEBURYX_ASSISTANT_ANALYSIS_MAX_ELEMENTS: '7' };

/** What the source holds, by the subject of the product read: A-1 is a loop of three with one more element off it; K-1 two loops of three, more cycles than the settings list; H-1 eight elements, more than the settings take; D-1 two elements and 101 links between them, two batches of the reader. */
const GRAPHS: Readonly<Record<string, { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] }>> = {
  'A-1': { nodes: ['A-1', 'A-2', 'A-3', 'A-4'].map(nodeOf), edges: [edgeOf('L-1', 'A-1', 'A-2'), edgeOf('L-2', 'A-2', 'A-3'), edgeOf('L-3', 'A-3', 'A-1'), edgeOf('L-4', 'A-3', 'A-4')] },
  'K-1': { nodes: ['K-1', 'K-2', 'K-3', 'K-4', 'K-5', 'K-6'].map(nodeOf), edges: [edgeOf('M-1', 'K-1', 'K-2'), edgeOf('M-2', 'K-2', 'K-3'), edgeOf('M-3', 'K-3', 'K-1'), edgeOf('M-4', 'K-4', 'K-5'), edgeOf('M-5', 'K-5', 'K-6'), edgeOf('M-6', 'K-6', 'K-4')] },
  'D-1': { nodes: ['D-1', 'D-2'].map(nodeOf), edges: Array.from({ length: 101 }, (_, index) => edgeOf(`W-${index}`, index % 2 === 0 ? 'D-1' : 'D-2', index % 2 === 0 ? 'D-2' : 'D-1')) },
  'H-1': { nodes: ['H-1', 'H-2', 'H-3', 'H-4', 'H-5', 'H-6', 'H-7', 'H-8'].map(nodeOf), edges: [edgeOf('P-1', 'H-1', 'H-2')] },
};
const NODES = Object.values(GRAPHS).flatMap((graph) => graph.nodes);
const EDGES = Object.values(GRAPHS).flatMap((graph) => graph.edges);
const subjectOf = (asked: unknown): string => Object.keys(GRAPHS).find((id) => JSON.stringify(asked).includes(`"${id}"`)) ?? 'A-1';
/** What the product read of a subject lists: the elements and relationships of its graph. */
const loopResult = (subject = 'A-1'): AskRunResult => {
  const graph = GRAPHS[subject] ?? { nodes: [], edges: [] };
  return askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: graph.nodes.length + graph.edges.length, scope: 'rows' }, nodes: graph.nodes, edges: graph.edges, notices: [], warnings: [] } });
};

const graphReader: Pick<RigOptions, 'readNodes' | 'readEdges'> = {
  readNodes: (refs) => NODES.filter((node) => refs.entities.some((ref) => ref.stableId === node.ref.stableId)),
  readEdges: (refs) => EDGES.filter((edge) => refs.edges.some((ref) => 'stableId' in edge.ref && ref.stableId === edge.ref.stableId)),
};

interface Script {
  readonly calls: readonly (readonly { name: string; args: Record<string, unknown> }[])[];
  readonly answer?: ReturnType<typeof answerOn>;
  readonly over?: RigOptions;
  readonly body?: Record<string, unknown>;
  readonly noLedger?: boolean;
  /** Settings beside the file's analysis settings, which every turn shares. */
  readonly env?: Record<string, string>;
  readonly request?: Parameters<Awaited<ReturnType<typeof rig>>['request']>[1];
}

/** One turn through the route over a scripted model, with the application's own offer of the starter tools and a source that holds the loop; the texts the model was sent are kept. */
async function turnOf(script: Script) {
  let model = fakeModel();
  for (const call of script.calls) model = model.respondWithTools([...call]);
  const final = model.respondWithTools([script.answer ?? answerOn(`${V.title} A-1 is in view.`, ['n1'])]).respond(new AIMessage('Done.'));
  const read = readAssistantSettings({ ...ENV, ...script.env });
  if (!read.ok) throw new Error(`the settings are not valid: ${read.problems.join('; ')}`);
  const { settings } = read;
  let run: AgentRun | undefined;
  const r = await rig({
    reply: VIEW,
    run: (_continuing, asked) => ({ status: 'ok', result: loopResult(subjectOf(asked)) }),
    ...graphReader,
    agent: { model: final, maxCalls: 10, starter: productStarterOffer({ settings: () => settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }), ...(script.noLedger === true ? { noLedger: true } : {}), onRun: (ran) => (run = ran) },
    ...script.over,
  });
  const outcome = await answerOf(r.route.handler(r.request({ ...VIEW_BODY, ...script.body }, script.request))).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { r, outcome, model: final, run };
}

/** The texts the model was given as the result of a tool, from the latest call the scripted model received that holds one: a later call may have dropped it to fit the input budget. */
const toolTexts = (model: unknown, name: string): string[] => {
  const calls = (model as { calls?: { messages: { type?: string; name?: string; content: unknown }[] }[] }).calls ?? [];
  const texts = calls.map((call) => call.messages.filter((message) => message.type === 'tool' && message.name === name).map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content))));
  return texts.findLast((found) => found.length > 0) ?? [];
};

const idsOf = (refs: unknown): { entities: string[]; edges: string[] } => {
  const held = refs as ElementRefs;
  return { entities: held.entities.map((ref) => ref.stableId).sort(), edges: held.edges.map((ref) => ref.stableId).sort() };
};

describe('the analysis tools in the live turn: the input', () => {
  it('reads again through the investigation\'s reader the references of the reads the turn holds and of the view it called, with the turn\'s mask', async () => {
    const { r } = await turnOf({ calls: [[view], [byId()], [cycles()]] });
    expect(r.elementReads).toHaveLength(2);
    const [viewRead, input] = r.elementReads;
    expect(idsOf(input?.refs)).toEqual({ entities: ['A-1', 'A-2', 'A-3', 'A-4'], edges: ['L-1', 'L-2', 'L-3', 'L-4'] });
    expect(input?.mask).toBe(viewRead?.mask);
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.kind, step?.outcome])).toEqual([['view', 'view', 'ok'], ['byId', 'intent', 'ok'], ['find_cycles', 'analysis', 'ok']]);
  });

  it('holds the view only once the turn called it', async () => {
    const { r } = await turnOf({ calls: [[view], [cycles()]] });
    expect(idsOf(r.elementReads[1]?.refs)).toEqual({ entities: ['A-1', 'A-2'], edges: [] });
    const without = await turnOf({ calls: [[cycles()]] });
    expect(without.r.elementReads).toHaveLength(0);
    expect(stepsOf(without.r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['find_cycles', 'refused']]);
  });

  it('reads with the mask a masked turn asked for', async () => {
    const { r } = await turnOf({ calls: [[view], [cycles()]], body: { mask: true } });
    expect(r.elementReads.map((entry) => entry.mask)).toEqual([true, true]);
  });

  it('takes nothing the model wrote: a reference or a scope in the arguments is refused with one event and reads nothing', async () => {
    const { r } = await turnOf({ calls: [[view], [cycles({ entities: [{ sourceId: SOURCE, entityType: V.anchor, stableId: 'A-9' }] })], [ranking({ sourceId: 'other', mask: false })]] });
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['ok', 'invalid-arguments', 'invalid-arguments']);
    expect(r.elementReads).toHaveLength(1);
  });

  it('holds on a resumed turn the replayed product read and the replayed view; the starter read made before the wait is not replayed', async () => {
    const pending = createMemoryAssistantPendingStore();
    const model = fakeModel().respondWithTools([view]).respondWithTools([{ name: 'get_elements', args: { keys: ['n2'] } }]).respondWithTools([byId('K-1')]).respondWithTools([cycles()]).respondWithTools([answerOn('The analysis of the input read found ≥ 1 cycle.', ['s2'])]).respond(new AIMessage('Done.'));
    const read = readAssistantSettings(ENV);
    if (!read.ok) throw new Error('the settings are not valid');
    const r = await rig({ reply: VIEW, ...graphReader, agent: { model, maxCalls: 10, starter: productStarterOffer({ settings: () => read.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }) }, pending, run: (continuing, asked) => ({ status: 'ok', result: continuing ? loopResult(subjectOf(asked)) : heavyResult() }) });
    const about = { ...VIEW_BODY, message: 'What is around K-1?' };
    const first = await answerOf(r.route.handler(r.request(about)));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${JSON.stringify(first).slice(0, 200)}`);
    const before = r.elementReads.length;
    await answerOf(r.route.handler(r.request({ ...about, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } })));
    const input = r.elementReads.slice(before).at(-1);
    expect(idsOf(input?.refs)).toEqual({ entities: ['A-1', 'A-2', 'K-1', 'K-2', 'K-3', 'K-4', 'K-5', 'K-6'], edges: ['M-1', 'M-2', 'M-3', 'M-4', 'M-5', 'M-6'] });
    expect(stepsOf(r.events).map((step) => step?.tool)).toEqual(['view', 'get_elements', 'byId', 'view', 'byId', 'find_cycles']);
  });

  it('selects the references of the reads it is given, product and starter reads alike, and none of an analysis', () => {
    const product = { tool: 'byId', result: loopResult() };
    expect(idsOf(heldRefsOf([product]))).toEqual({ entities: ['A-1', 'A-2', 'A-3', 'A-4'], edges: ['L-1', 'L-2', 'L-3', 'L-4'] });
    expect(idsOf(heldRefsOf([]))).toEqual({ entities: [], edges: [] });
    const node = { element: { sourceId: SOURCE, entityType: V.anchor, stableId: 'A-9' } };
    const elements = { tool: 'get_elements', starter: { kind: 'elements', listed: new Map([['A-9', node]]) } };
    const analysis = { tool: 'find_cycles', starter: { kind: 'analysis', listed: new Map([['A-8', { element: { sourceId: SOURCE, entityType: V.anchor, stableId: 'A-8' } }]]) } };
    expect(idsOf(heldRefsOf([elements, analysis] as never))).toEqual({ entities: ['A-9'], edges: [] });
  });
});

describe('the analysis tools in the live turn: where they are offered', () => {
  it('are offered with the turn\'s ledger and the investigation\'s reader, beside get_elements', async () => {
    const { run } = await turnOf({ calls: [[view]] });
    expect(run?.offered[0]).toEqual(expect.arrayContaining(['find_cycles', 'rank_and_group', 'get_elements']));
    expect(run?.offered[0]).not.toContain('flow_summary');
    expect(run?.offered[0]).not.toContain('shared_identifiers');
  });

  it('leave the pack\'s patterns to the agent run: a turn whose request lists them is offered no pattern tool', async () => {
    const packPatterns = () => ({ version: 'list-1', patterns: [{ id: 'p', label: 'Label p', anchorType: V.anchor, form: { kind: 'preset', template: 'shared-attribute', parameters: { anchor: V.anchor, attribute: V.anchor, via: V.links[0] } } }] }) as never;
    const { run } = await turnOf({ calls: [[view]], request: { packPatterns } });
    expect(run?.offered[0]).toEqual(expect.arrayContaining(['get_elements']));
    expect((run?.offered[0] ?? []).filter((name: string) => name.startsWith('pack_pattern'))).toEqual([]);
  });

  it('are absent with no ledger, and a call by name reads nothing', async () => {
    const { r, run } = await turnOf({ calls: [[view], [cycles()]], noLedger: true });
    expect(run?.offered[0]).not.toContain('find_cycles');
    expect(r.elementReads).toHaveLength(1);
  });

  it('are not installed for a scope with no investigation, no reader of it, or no check that the source or the investigation may be read', () => {
    const read = readAssistantSettings(ENV);
    if (!read.ok) throw new Error('the settings are not valid');
    const offer = productStarterOffer({ settings: () => read.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined });
    const added: string[] = [];
    const dispatch = { addTool: (tool: { implementation: { descriptor: { name: string } } }) => void added.push(tool.implementation.descriptor.name) };
    const held = { refs: () => ({ entities: [], edges: [] }), viewKeys: () => [] };
    const install = (scope: object) => offer.analysis?.({ scope, dispatch, held } as never);
    const readable = { readElements: async () => ({}), askSourceReadable: async () => undefined, investigationReadable: async () => undefined };
    install({ sourceId: SOURCE, request: readable });
    install({ sourceId: SOURCE, investigationId: 'inv-1', request: {} });
    install({ sourceId: SOURCE, investigationId: 'inv-1', request: { ...readable, readElements: undefined } });
    install({ sourceId: SOURCE, investigationId: 'inv-1', request: { ...readable, askSourceReadable: undefined } });
    install({ sourceId: SOURCE, investigationId: 'inv-1', request: { ...readable, investigationReadable: undefined } });
    expect(added).toEqual([]);
    install({ sourceId: SOURCE, investigationId: 'inv-1', request: readable });
    expect(added).toEqual(['find_cycles', 'rank_and_group']);
  });

  it('leave a tool they do not install to a not-offered event of its own: flow_summary with no roles mapped reads nothing', async () => {
    const { r, run } = await turnOf({ calls: [[view], [{ name: 'flow_summary', args: {} }]] });
    expect(run?.offered[0]).not.toContain('flow_summary');
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['view', 'ok'], ['unknown', 'not-offered']]);
    expect(r.elementReads).toHaveLength(1);
  });

  it('end the turn AUDIT_UNAVAILABLE with no answer when the not-offered event cannot be written', async () => {
    const { r, outcome } = await turnOf({ calls: [[view], [{ name: 'flow_summary', args: {} }]], over: { sinkRejects: (event) => event.action === STEP_ACTION && JSON.stringify(event.detail).includes('not-offered') } });
    expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(JSON.stringify(r.events)).not.toContain('is in view.');
  });
});

describe('the analysis tools in the live turn: what the model reads', () => {
  it('gives find_cycles as a finding line and one keyed line per cycle citing its elements, never the result\'s JSON', async () => {
    const { model } = await turnOf({ calls: [[byId()], [cycles()]] });
    const text = toolTexts(model, 'find_cycles').join('\n');
    expect(text).not.toContain('"status"');
    expect(text).not.toContain('"output"');
    expect(text).toMatch(/^s2: analysis of cycles over the input read: 1 finding · exact within the input · input: 4 nodes and 4 links · exact within the input · cycles: 1 · exact within the input$/mu);
    expect(text).toMatch(/^s3: cycle of length 3: r\d, r\d, r\d by r\d, r\d, r\d$/mu);
  });

  it('gives rank_and_group as a finding line, one line per ranked node with its score and one per group', async () => {
    const { model } = await turnOf({ calls: [[byId()], [ranking()]] });
    const text = toolTexts(model, 'rank_and_group').join('\n');
    expect(text).toMatch(/^s2: analysis of ranking and groups over the input read: \d+ findings · exact within the input · input: 4 nodes and 4 links · exact within the input · nodes ranked over: 4 · exact within the input · nodes ranked: 3 · exact within the input · groups: \d+ · exact within the input$/mu);
    expect(text).toMatch(/^s3: rank 1 by pagerank, score 0\.\d+, in group \S+: r\d$/mu);
    expect(text).toMatch(/^s\d: group \S+ of \d members: r\d(, r\d)+$/mu);
    expect(text).toMatch(/^r\d: .* \| analysis: pagerank: 0\.\d+$/mu);
    expect(text).not.toContain('"ranking"');
  });
});

describe('the analysis tools in the live turn: what a step costs', () => {
  it('charges each input batch to the starter dispatch\'s read ceiling, not to the step\'s own reads or the turn\'s rows, and makes no model call of its own', async () => {
    const { r, model } = await turnOf({ calls: [[byId()], [cycles()]] });
    expect(stepsOf(r.events).find((entry) => entry?.tool === 'find_cycles')?.cost).toMatchObject({ reads: 0, rows: 0 });
    expect(r.elementReads).toHaveLength(1);
    const product = await turnOf({ calls: [[byId()], [byId()]] });
    expect((model as { calls?: unknown[] }).calls?.length).toBe((product.model as { calls?: unknown[] }).calls?.length);
    // the 103 lines of the read fit the model's input only with a larger budget than the rig's
    const spent = await turnOf({ calls: [[byId('D-1')], [cycles()]], env: { NEBURYX_ASSISTANT_MAX_STEPS: '1', NEBURYX_ASSISTANT_MAX_PAGES: '1' }, over: { maxInputTokens: 100_000 } });
    expect(spent.r.elementReads).toHaveLength(1);
    const text = toolTexts(spent.model, 'find_cycles').join('\n');
    expect(text).toMatch(/^s2: analysis of cycles over the input read: .* · partial · .*left out \(budget\)( · .*)?$/mu);
    expect(text).not.toMatch(/\d+ left out \(budget\)/u);
  });

  it('is refused over the turn\'s step ceiling before its input is read', async () => {
    const { r } = await turnOf({ calls: [[byId()], [cycles()], [ranking()]], over: { loopSteps: 2 } });
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['byId', 'ok'], ['find_cycles', 'ok'], ['rank_and_group', 'over-ceiling']]);
    expect(r.elementReads).toHaveLength(1);
  });
});

describe('the analysis tools in the live turn: partial and unanswered results', () => {
  it('labels a cut list partial, its count a lower bound and gives the reason for what was left out', async () => {
    const { model, outcome } = await turnOf({ calls: [[byId('K-1')], [cycles()]], answer: answerOn('The analysis of the input read found ≥ 1 cycle.', ['s2']) });
    const text = toolTexts(model, 'find_cycles').join('\n');
    expect(text).toMatch(/^s2: analysis of cycles over the input read: ≥ 1 finding · partial · lower bound · input: 6 nodes and 6 links · exact within the input · cycles: ≥ 1 · lower bound · ≥ 1 left out \(limit cycles\) · lower bound$/mu);
    expect(text).toMatch(/^s3: cycle of length 3: /mu);
    expect(text).not.toMatch(/^s4:/mu);
    expect(outcome).toMatchObject({ value: { reads: expect.arrayContaining([expect.objectContaining({ tool: 'find_cycles', kind: 'starter', partial: true })]) } });
  });

  it('gives an input over the settings as a sentence with its code and no finding line', async () => {
    const { model, r } = await turnOf({ calls: [[byId('H-1')], [cycles()]] });
    const text = toolTexts(model, 'find_cycles').join('\n');
    expect(text).toContain('Not analysed: the analysis was refused (limit-elements). Nothing was found or ruled out.');
    expect(text).not.toMatch(/^s2:/mu);
    expect(text).not.toContain('"status"');
    expect(stepsOf(r.events).find((step) => step?.tool === 'find_cycles')).toMatchObject({ outcome: 'refused', codes: ['limit-elements'] });
  });

  it('gives an empty input as a sentence with its code, having read nothing', async () => {
    const { model, r } = await turnOf({ calls: [[cycles()]] });
    expect(toolTexts(model, 'find_cycles').join('\n')).toMatch(/^Not analysed: the analysis was refused \(input-empty\)\. Nothing was found or ruled out\.$/mu);
    expect(r.elementReads).toHaveLength(0);
  });

  it('analyses only what the reader still resolves: an element no longer there leaves the input and its links', async () => {
    const { model } = await turnOf({ calls: [[byId()], [cycles()]], over: { readNodes: (refs) => NODES.filter((node) => node.ref.stableId !== 'A-4' && refs.entities.some((ref) => ref.stableId === node.ref.stableId)) } });
    expect(toolTexts(model, 'find_cycles').join('\n')).toMatch(/input: 3 nodes and 3 links/u);
  });

  it('says a turn stop by its reason, and a refusal, denial or failure by its code; never a raw result', () => {
    const refused = JSON.stringify({ status: 'refused', code: 'cancelled' });
    expect(analysisSentenceOf(refused, 'cancelled')).toBe('Not analysed: the turn was cancelled while the analysis ran. Nothing was found or ruled out.');
    expect(analysisSentenceOf(refused, 'deadline')).toBe('Not analysed: the turn ran out of time while the analysis ran. Nothing was found or ruled out.');
    expect(analysisSentenceOf(JSON.stringify({ status: 'denied', code: 'masked' }), 'denied')).toBe('Not analysed: you may not read the input (masked). Nothing was found or ruled out.');
    expect(analysisSentenceOf(JSON.stringify({ status: 'failed', code: 'Not A Code' }), 'failed')).toBe('Not analysed: the analysis failed. Nothing was found or ruled out.');
    expect(analysisSentenceOf('not json', 'failed')).toBe('Not analysed: the result could not be used. Nothing was found or ruled out.');
  });
});

describe('the analysis tools in the live turn: the audit', () => {
  it('end the turn AUDIT_UNAVAILABLE and withhold the result when an admitted analysis\'s event cannot be written', async () => {
    const { outcome, r } = await turnOf({ calls: [[byId()], [cycles()]], over: { sinkRejects: (event) => event.action === STEP_ACTION && JSON.stringify(event.detail).includes('find_cycles') } });
    expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(JSON.stringify(r.events)).not.toContain('cycle of length');
  });
});

describe('the analysis tools in the live turn: what the answer may say', () => {
  it('accepts a sentence that cites the finding and the elements it names', async () => {
    const { outcome } = await turnOf({ calls: [[byId()], [cycles()]], answer: answerOn(`${V.title} A-1 is in a cycle of length 3.`, ['r1', 's3']) });
    expect(JSON.stringify(outcome)).toContain('is in a cycle of length 3.');
  });

  it('refuses a key no line holds', async () => {
    const { outcome } = await turnOf({ calls: [[byId()], [cycles()]], answer: answerOn(`${V.title} A-9 is in a cycle of length 3.`, ['s9']) });
    expect(JSON.stringify(outcome)).not.toContain('is in a cycle of length 3.');
  });

  it('refuses a figure the lines do not hold', async () => {
    const { outcome } = await turnOf({ calls: [[byId()], [cycles()]], answer: answerOn('The analysis found 5 cycles.', ['s2']) });
    expect(JSON.stringify(outcome)).not.toContain('found 5 cycles');
  });

  it('accepts the labelled lower bound of a cut list with its label, and refuses the same figure, of cycles or of findings, stated bare or as exact', async () => {
    const labelled = await turnOf({ calls: [[byId('K-1')], [cycles()]], answer: answerOn('The analysis of the input read found ≥ 1 cycle.', ['s2']) });
    expect(JSON.stringify(labelled.outcome)).toContain('found ≥ 1 cycle.');
    const findings = await turnOf({ calls: [[byId('K-1')], [cycles()]], answer: answerOn('The analysis found ≥ 1 finding in the input.', ['s2']) });
    expect(JSON.stringify(findings.outcome)).toContain('found ≥ 1 finding in the input.');
    for (const text of ['The analysis of the input read found exactly 1 cycle.', 'The analysis of the input read found 1 cycle.', 'The analysis found 1 finding in the input.', 'The analysis found exactly 1 finding in the input.']) {
      const { outcome } = await turnOf({ calls: [[byId('K-1')], [cycles()]], answer: answerOn(text, ['s2']) });
      expect(JSON.stringify(outcome)).not.toContain(text);
    }
  });

  it('refuses an exact figure of the input stated as a total of the source', async () => {
    const text = 'The source holds exactly 1 cycle in total.';
    const { outcome } = await turnOf({ calls: [[byId()], [cycles()]], answer: answerOn(text, ['s2']) });
    expect(JSON.stringify(outcome)).not.toContain(text);
  });

  it('refuses a labelled lower bound of the input stated as a total of the source', async () => {
    const text = 'The source holds ≥ 1 cycle in total.';
    const { outcome } = await turnOf({ calls: [[byId('K-1')], [cycles()]], answer: answerOn(text, ['s2']) });
    expect(JSON.stringify(outcome)).not.toContain(text);
  });

  it('ranks by the scores the lines send: the top-ranked element over all ranked elements is accepted, another element or a set that leaves one out is refused', async () => {
    const all = ['r1', 'r2', 'r3', 'r4'];
    const right = await turnOf({ calls: [[byId()], [ranking({ top: 4 })]], answer: answerOn(`${V.title} A-3 has the largest pagerank.`, all) });
    expect(JSON.stringify(right.outcome)).toContain('has the largest pagerank.');
    for (const [text, cites] of [[`${V.title} A-1 has the largest pagerank.`, all], [`${V.title} A-3 has the largest pagerank.`, ['r1', 'r2', 'r3']]] as const) {
      const { outcome } = await turnOf({ calls: [[byId()], [ranking({ top: 4 })]], answer: answerOn(text, [...cites]) });
      expect(JSON.stringify(outcome)).not.toContain(text);
    }
  });

  it('accepts a ranked score the line gives and refuses one it does not', async () => {
    const given = await turnOf({ calls: [[byId()], [ranking()]], answer: answerOn(`${V.title} A-3 has a pagerank of 0.3079.`, ['r3', 's3']) });
    expect(JSON.stringify(given.outcome)).toContain('has a pagerank of 0.3079.');
    const other = await turnOf({ calls: [[byId()], [ranking()]], answer: answerOn(`${V.title} A-3 has a pagerank of 0.9.`, ['r3', 's3']) });
    expect(JSON.stringify(other.outcome)).not.toContain('has a pagerank of 0.9.');
  });
});

describe('the analysis tools in the live turn: the runner', () => {
  it('install on the process\'s one runner: other analysis settings are refused, never given a second pool', () => {
    const other = readAssistantSettings({ ...ENV, NEBURYX_ASSISTANT_ANALYSIS_MAX_CYCLES: '2' });
    const same = readAssistantSettings(ENV);
    if (!other.ok || !same.ok) throw new Error('the settings are not valid');
    const dispatch = { addTool: () => undefined };
    const held = { refs: () => ({ entities: [], edges: [] }), viewKeys: () => [] };
    const scope = { sourceId: SOURCE, investigationId: 'inv-1', request: { readElements: async () => ({}), askSourceReadable: async () => undefined, investigationReadable: async () => undefined } };
    const install = (settings: typeof same.settings) => productStarterOffer({ settings: () => settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }).analysis?.({ scope, dispatch, held } as never);
    install(same.settings);
    install(same.settings);
    expect(() => install(other.settings)).toThrow(AnalysisRunnerConflictError);
  });
});

describe('the lists rank_and_group cuts for display, through the checked answer', () => {
  const party = (id: string) => ({ sourceId: 'demo', entityType: V.anchor, stableId: id });
  const members = Array.from({ length: 25 }, (_, index) => party(`m${index}`));
  const SIZE = 'The input read holds 30 nodes and 435 links; the result lists 2 findings.';
  const product: AskRunResult = askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: 1, scope: 'rows' }, nodes: [], edges: [], notices: [], warnings: [] } });
  const coverage = { scope: 'input', retrieved: { quality: 'exact', value: 435, scope: 'input' }, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 };
  const text = JSON.stringify({
    status: 'partial',
    output: { measure: 'degree', ranking: [{ node: party('m0'), rank: 1, score: 29 }], groups: [{ id: 'g1', size: 30, members }], nodeCount: { quality: 'exact', value: 30, scope: 'input' }, rankedCount: { quality: 'exact', value: 1, scope: 'input' }, groupCount: { quality: 'exact', value: 1, scope: 'input' } },
    citations: [{ kind: 'coverage', key: 'c1' }],
    coverage,
    omitted: [{ code: 'members-cut', count: { quality: 'exact', value: 5, scope: 'input' } }],
  });

  it('labels the result partial, its findings a lower bound, counts the members left out exactly and refuses the findings stated as exact', () => {
    const starter = analysisReadOf('rank_and_group', text, [SIZE]);
    if (starter === undefined) throw new Error('the result is not a usable result');
    const { assembled } = assembleResults([{ tool: 'byId', result: product }, { tool: 'rank_and_group', starter }]);
    const line = assembled.lines.get('s2') ?? '';
    expect(line).toContain('≥ 2 findings · partial · lower bound');
    expect(line).toContain('5 left out (members cut) · exact');
    expect([...assembled.lines.values()].join('\n')).toContain('group g1 of 30 members, 25 listed');
    const kept = (sentence: string) => judgeSentences([{ text: sentence, cites: ['s2'] }], checkedTextOf(assembled)).kept.length === 1;
    expect(kept('The analysis found ≥ 2 findings in the input.')).toBe(true);
    expect(kept('The analysis found exactly 2 findings in the input.')).toBe(false);
  });
});
