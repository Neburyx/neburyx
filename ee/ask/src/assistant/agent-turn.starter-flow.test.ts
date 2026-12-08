import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { judgeSentences } from '@neburyx-kit/grounded-answers';
import { STEP_ACTION, type AgentRun } from '@neburyx/ee-assistant-agent';
import { askRunResultSchema, parseAuditDetail, type AnalysisRoles, type AskRunResult, type AuditEvent, type GraphEdge, type GraphNode, type GraphProperty } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { checkedTextOf, withPartsCited } from '../case-summary/judge.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { SHAPES, type Shape } from '../testing/analysis-rig.js';
import { VIEW_BODY, answerOf, ok, rig, type RigOptions } from '../testing/assistant-rig.js';
import { readAssistantSettings } from './settings.js';
import { productStarterOffer } from './starter-production.js';
import { analysisReadOf } from './starter-read.js';
import { assembleResults } from './tool-answer.js';

afterAll(removeAskFolders);

const SOURCE = 'demo';
const VIEW = ok('{"route":"view"}');
const WINDOW = { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 3600 };
const byId = { name: 'byId', args: { id: 'A' } };
const flow = { name: 'flow_summary', args: WINDOW };
const shared = { name: 'shared_identifiers', args: { basis: 'value' } };
const answerOn = (text: string, cites: string[]) => ({ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text, cites }] }] } });
const stepsOf = (events: readonly AuditEvent[]) => events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step);

const prop = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text', masked = false): GraphProperty => ({ key, ...(masked ? {} : { value }), dataClass, masked });
const nodeOf = (type: string, stableId: string, properties: GraphProperty[] = []): GraphNode => ({ ref: { sourceId: SOURCE, entityType: type, stableId }, display: { title: `Element ${stableId}`, type }, properties, qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const linkOf = (type: string, from: GraphNode, to: GraphNode, stableId: string, properties: GraphProperty[] = []): GraphEdge => ({ ref: { sourceId: SOURCE, type, from: from.ref.entityType, to: to.ref.entityType, stableId }, from: from.ref, to: to.ref, type, direction: 'from-to', semantics: 'stored', properties, evidenceRefs: [], qualityFlags: [] });

/** The roles a mapping of the shape gives, as the application reads them from the mapping: the actors, the identifier with its value and class, and the value link with its time. */
const rolesOf = (s: Shape, over: Partial<AnalysisRoles> = {}): AnalysisRoles => ({
  actors: [s.party],
  identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: 'phone' }],
  relationships: [{ type: s.rel, valueProperty: s.amount, timeProperty: s.when, unit: { kind: 'property', property: s.code }, hasTime: true }],
  intermediaries: [],
  ...over,
});
const NO_ROLES: AnalysisRoles = { actors: [], identifiers: [], relationships: [], intermediaries: [] };

/** The graph of a shape: value gathering at Z from A and B and passing on to C within minutes, and two actors holding identifiers of one value. */
function graphOf(s: Shape, masked = false) {
  const [a, b, c, z] = ['A', 'B', 'C', 'Z'].map((id) => nodeOf(s.party, id)) as [GraphNode, GraphNode, GraphNode, GraphNode];
  const moves = (from: GraphNode, to: GraphNode, id: string, amount: string, at: string, hidden = false) => linkOf(s.rel, from, to, id, [prop(s.amount, amount, 'number', hidden), prop(s.when, at, 'dateTime'), prop(s.code, 'xu')]);
  const [h1, h2] = ['H1', 'H2'].map((id) => nodeOf(s.party, id)) as [GraphNode, GraphNode];
  const [i1, i2] = ['I1', 'I2'].map((id) => nodeOf(s.ident, id, [prop(s.number, '555')])) as [GraphNode, GraphNode];
  return {
    nodes: [a, b, c, z, h1, h2, i1, i2],
    edges: [moves(a, z, 'E1', '100', '2026-03-01T10:00:00Z'), moves(b, z, 'E2', '90', '2026-03-01T10:05:00Z', masked), moves(z, c, 'E3', '95', '2026-03-01T10:10:00Z'), linkOf(s.plainRel, h1, i1, 'U1'), linkOf(s.plainRel, h2, i2, 'U2')],
  };
}

interface Script {
  readonly shape: Shape;
  readonly calls: readonly (readonly { name: string; args: Record<string, unknown> }[])[];
  readonly roles?: AnalysisRoles;
  readonly answer?: ReturnType<typeof answerOn>;
  readonly over?: RigOptions;
  readonly masked?: boolean;
  readonly body?: Record<string, unknown>;
}

/** One turn through the route over a scripted model, with the application's own offer, the shape's graph behind the product read, and the roles the mapping gives. */
async function turnOf(script: Script) {
  let model = fakeModel();
  for (const call of script.calls) model = model.respondWithTools([...call]);
  const final = model.respondWithTools([script.answer ?? answerOn('Nothing is said.', ['s1'])]).respond(new AIMessage('Done.'));
  const read = readAssistantSettings({});
  if (!read.ok) throw new Error('the default settings are not valid');
  const graph = graphOf(script.shape, script.masked);
  const result: AskRunResult = askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: graph.nodes.length + graph.edges.length, scope: 'rows' }, nodes: graph.nodes, edges: graph.edges, notices: [], warnings: [] } });
  let run: AgentRun | undefined;
  const r = await rig({
    reply: VIEW,
    run: () => ({ status: 'ok', result }),
    readNodes: (refs) => graph.nodes.filter((node) => refs.entities.some((ref) => ref.stableId === node.ref.stableId)),
    readEdges: (refs) => graph.edges.filter((edge) => refs.edges.some((ref) => 'stableId' in edge.ref && ref.stableId === edge.ref.stableId)),
    agent: { model: final, maxCalls: 10, starter: productStarterOffer({ settings: () => read.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }), onRun: (ran) => (run = ran) },
    ...script.over,
  });
  const roles = script.roles ?? rolesOf(script.shape);
  const outcome = await answerOf(r.route.handler(r.request({ ...VIEW_BODY, ...script.body }, { analysisRoles: () => roles }))).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { r, outcome, model: final, run };
}

/** The texts the model was given as the result of a tool, from the latest call that holds one. */
const toolTexts = (model: unknown, name: string): string => {
  const calls = (model as { calls?: { messages: { type?: string; name?: string; content: unknown }[] }[] }).calls ?? [];
  const texts = calls.map((call) => call.messages.filter((message) => message.type === 'tool' && message.name === name).map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content))));
  return (texts.findLast((found) => found.length > 0) ?? []).join('\n');
};
const keyOf = (text: string, id: string): string => new RegExp(`^(r\\d+): [^\\n]*Element ${id}(?![\\w-])`, 'mu').exec(text)?.[1] ?? 'none';

describe.each(SHAPES)('flow_summary and shared_identifiers in the live turn, $name', (s) => {
  describe('where they are offered', () => {
    it('are not offered with no role mapped, and a call by name is not-offered with its one event and reads nothing', async () => {
      const { r, run } = await turnOf({ shape: s, roles: NO_ROLES, calls: [[byId], [flow], [shared]] });
      expect(run?.offered[0]).toEqual(expect.arrayContaining(['find_cycles', 'rank_and_group']));
      expect(run?.offered[0]).not.toContain('flow_summary');
      expect(run?.offered[0]).not.toContain('shared_identifiers');
      expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['byId', 'ok'], ['unknown', 'not-offered'], ['unknown', 'not-offered']]);
      expect(r.elementReads).toHaveLength(0);
    });

    it('leave flow_summary out where the value link has no time, and shared_identifiers out where no actor is mapped', async () => {
      const untimed = rolesOf(s, { actors: [], relationships: [{ type: s.rel, valueProperty: s.amount, hasTime: false }] });
      const { run } = await turnOf({ shape: s, roles: untimed, calls: [[byId]] });
      expect(run?.offered[0]).not.toContain('flow_summary');
      expect(run?.offered[0]).not.toContain('shared_identifiers');
    });

    it('offer flow_summary where only an intermediary has a time, and not shared_identifiers', async () => {
      const intermediary = rolesOf(s, { identifiers: [], relationships: [], intermediaries: [{ entityType: s.otherIdent, firstLeg: s.plainRel, secondLeg: s.plainRel, valueProperty: s.amount, timeProperty: s.when, hasTime: true }] });
      const { run } = await turnOf({ shape: s, roles: intermediary, calls: [[byId]] });
      expect(run?.offered[0]).toContain('flow_summary');
      expect(run?.offered[0]).not.toContain('shared_identifiers');
    });

    it('offer both where the value link has a time and identifier and actor types are mapped', async () => {
      const { run } = await turnOf({ shape: s, calls: [[byId]] });
      expect(run?.offered[0]).toEqual(expect.arrayContaining(['flow_summary', 'shared_identifiers', 'find_cycles', 'rank_and_group']));
    });
  });

  describe('what the model reads', () => {
    it('gives flow_summary as keyed lines for fan-in and rapid movement with their own counts, the amount as converted, and a finding line; never the result\'s JSON', async () => {
      const { model } = await turnOf({ shape: s, calls: [[byId], [flow]] });
      const text = toolTexts(model, 'flow_summary');
      expect(text).not.toContain('"fanIn"');
      expect(text).not.toContain('"status"');
      const z = keyOf(text, 'Z');
      expect(text).toMatch(new RegExp(`^s2: analysis of flow of value over the input read: 2 findings · exact within the input · input: 8 nodes and 5 links · exact within the input · fan-in and fan-out: 1 · exact within the input · rapid movement: 1 · exact within the input$`, 'mu'));
      expect(text).toMatch(new RegExp(`^s3: fan-in: links 2, counterparts 2: ${z}$`, 'mu'));
      expect(text).toMatch(new RegExp(`^s4: rapid movement of 95 xu: links in 1, links out 1: ${z}$`, 'mu'));
    });

    it('counts a link whose amount is masked, in the step\'s sentence, and never shows its amount', async () => {
      const { model } = await turnOf({ shape: s, masked: true, calls: [[byId], [flow]] });
      const text = toolTexts(model, 'flow_summary');
      expect(text).not.toMatch(/\b90\b/u);
      expect(text).toContain('Link values that were masked, unavailable or unreadable: 1 (exact).');
    });

    it('gives shared_identifiers as a keyed line per group citing its actors and identifiers, never the shared value, with the keys compared in the finding line', async () => {
      const { model } = await turnOf({ shape: s, calls: [[byId], [shared]] });
      const text = toolTexts(model, 'shared_identifiers');
      expect(text).not.toContain('"groups"');
      expect(text).toMatch(new RegExp(`^s2: analysis of shared identifiers over the input read: 1 finding · exact within the input · input: 8 nodes and 5 links · exact within the input · values compared only within: identifier_value:class:phone \\(one data class: ${s.ident}\\)$`, 'mu'));
      const group = /^s3: [^\n]*$/mu.exec(text)?.[0] ?? '';
      expect(group).toMatch(/^s3: actors sharing an identifier value: actors 2, identifiers 2: r\d+, r\d+, r\d+, r\d+$/u);
      expect(group).not.toContain('555');
    });
  });

  describe('what the answer may say', () => {
    it('accepts a sentence that cites the finding and the element it names, and refuses a figure or a key no line holds', async () => {
      const first = await turnOf({ shape: s, calls: [[byId], [flow]] });
      const z = keyOf(toolTexts(first.model, 'flow_summary'), 'Z');
      const right = await turnOf({ shape: s, calls: [[byId], [flow]], answer: answerOn('Element Z receives from 2 counterparts in the input.', [z, 's3']) });
      expect(JSON.stringify(right.outcome)).toContain('receives from 2 counterparts in the input.');
      for (const [text, cites] of [['Element Z receives from 2 counterparts.', [z, 's3']], ['Element Z receives from 2 counterparts in total.', [z, 's3']], ['Element Z receives from 3 counterparts in the input.', [z, 's3']], ['Element Z receives from 2 counterparts in the input.', [z, 's9']]] as const) {
        const { outcome } = await turnOf({ shape: s, calls: [[byId], [flow]], answer: answerOn(text, [...cites]) });
        expect(JSON.stringify(outcome)).not.toContain(text);
      }
    });
  });

  describe('refusals, ceilings and the audit', () => {
    it('refuses an argument the schema does not hold with one event and reads nothing', async () => {
      const { r } = await turnOf({ shape: s, calls: [[byId], [{ name: 'flow_summary', args: { ...WINDOW, source: 'other' } }]] });
      expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['byId', 'ok'], ['flow_summary', 'invalid-arguments']]);
      expect(r.elementReads).toHaveLength(0);
    });

    it('is refused over the turn\'s step ceiling before its input is read', async () => {
      const { r } = await turnOf({ shape: s, calls: [[byId], [shared], [flow]], over: { loopSteps: 2 } });
      expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['byId', 'ok'], ['shared_identifiers', 'ok'], ['flow_summary', 'over-ceiling']]);
      expect(r.elementReads).toHaveLength(1);
    });

    it('reads with the mask a masked turn asked for', async () => {
      const { r } = await turnOf({ shape: s, calls: [[byId], [flow]], body: { mask: true } });
      expect(r.elementReads.map((entry) => entry.mask)).toEqual([true]);
    });

    it('ends the turn AUDIT_UNAVAILABLE and withholds the result when the step\'s event cannot be written', async () => {
      const { outcome } = await turnOf({ shape: s, calls: [[byId], [flow]], over: { sinkRejects: (event) => event.action === STEP_ACTION && JSON.stringify(event.detail).includes('flow_summary') } });
      expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    });

    it('adds no model call: the calls are those of a turn that reads a product tool', async () => {
      const analysis = await turnOf({ shape: s, calls: [[byId], [flow]] });
      const product = await turnOf({ shape: s, calls: [[byId], [byId]] });
      expect((analysis.model as { calls?: unknown[] }).calls?.length).toBe((product.model as { calls?: unknown[] }).calls?.length);
    });
  });
});

describe('the rapid movement part of flow_summary, through the checked answer', () => {
  const [{ party }] = SHAPES as [Shape];
  const z = { sourceId: SOURCE, entityType: party, stableId: 'Z' };
  const fanIn = [{ node: z, direction: 'in', status: 'fan', counts: [{ name: 'links', count: { quality: 'exact', value: 2, scope: 'members' } }, { name: 'counterparts', count: { quality: 'exact', value: 2, scope: 'input' } }] }];
  const coverage = { scope: 'input', retrieved: { quality: 'exact', value: 3, scope: 'input' }, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 };
  const SIZE = 'The input read holds 4 nodes and 3 links; the result lists 1 findings.';
  const resultOf = (status: 'ok' | 'partial', skipped: Record<string, unknown>, omitted: unknown[] = [], found: unknown[] = fanIn) => JSON.stringify({ status, output: { fanIn: found, fanOut: [], rapidMovement: [], skipped }, citations: [{ kind: 'coverage', key: 'c1' }], coverage, ...(status === 'partial' ? { omitted } : {}) });
  const product: AskRunResult = askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: 1, scope: 'rows' }, nodes: [nodeOf(party, 'Z')], edges: [], notices: [], warnings: [] } });
  const judgedOf = (text: string) => {
    const starter = analysisReadOf('flow_summary', text, [SIZE]);
    if (starter === undefined) throw new Error('the result is not a usable result');
    const { assembled } = assembleResults([{ tool: 'byId', result: product }, { tool: 'flow_summary', starter }]);
    const checked = checkedTextOf(assembled);
    return { line: assembled.lines.get('s2') ?? '', kept: (sentence: string, cites: string[] = ['s2']) => withPartsCited(judgeSentences([{ text: sentence, cites }], checked), checked).kept.length === 1 };
  };
  const NONE = ['Rapid movement: 0.', 'The analysis found 0 rapid movements in the input read.'];

  it('says a part that did not run, or stopped with nothing, is not covered, with no count, no zero and no "none", and refuses a figure for it', () => {
    const notRun = judgedOf(resultOf('partial', { fan: [] }, [{ code: 'rapid-movement-deadline' }]));
    expect(notRun.line).toContain('rapid movement: not covered (rapid movement deadline)');
    expect(notRun.line).not.toMatch(/rapid movement: (0|none)/u);
    for (const sentence of NONE) expect(notRun.kept(sentence)).toBe(false);
    const stopped = judgedOf(resultOf('partial', { fan: [], rapidMovement: [] }, [{ code: 'rapid-movement-cancelled' }]));
    expect(stopped.line).toContain('rapid movement: not covered (rapid movement cancelled)');
    for (const sentence of NONE) expect(stopped.kept(sentence)).toBe(false);
  });

  it('refuses a sentence of absence with no figure for a part that is not covered', () => {
    const notRun = judgedOf(resultOf('partial', { fan: [] }, [{ code: 'rapid-movement-deadline' }]));
    expect(notRun.kept('No rapid movement was found.')).toBe(false);
  });

  it('refuses a sentence of absence for a part that is not covered when it cites another line, with or without a word of presence', () => {
    const notRun = judgedOf(resultOf('partial', { fan: [] }, [{ code: 'rapid-movement-deadline' }]));
    for (const sentence of ['No rapid movement was found.', 'There is no rapid movement.']) {
      expect(notRun.kept(sentence)).toBe(false);
      expect(notRun.kept(sentence, ['s1'])).toBe(false);
    }
    const covered = judgedOf(resultOf('ok', { fan: [], rapidMovement: [] }));
    expect(covered.kept('No rapid movement was found in the input.')).toBe(true);
  });

  it('gives a fan entry that names its counterparts the same line as one that does not, naming the centre only', () => {
    const named = fanIn.map((entry) => ({ ...entry, counterparts: [{ sourceId: SOURCE, entityType: party, stableId: 'A' }, { sourceId: SOURCE, entityType: party, stableId: 'B' }] }));
    const without = analysisReadOf('flow_summary', resultOf('ok', { fan: [], rapidMovement: [] }), [SIZE]);
    const withNames = analysisReadOf('flow_summary', resultOf('ok', { fan: [], rapidMovement: [] }, [], named), [SIZE]);
    expect(withNames).toEqual(without);
    expect(withNames?.findings.map((finding) => finding.nodes)).toEqual([[z]]);
    expect(judgedOf(resultOf('ok', { fan: [], rapidMovement: [] }, [], named)).line).toBe(judgedOf(resultOf('ok', { fan: [], rapidMovement: [] })).line);
  });

  it('names fan-in and fan-out apart: an absence of either is kept when they were examined in full and refused when they were not', () => {
    const covered = judgedOf(resultOf('ok', { fan: [], rapidMovement: [] }, [], []));
    expect(covered.kept('No fan-in was found in the input.')).toBe(true);
    expect(covered.kept('No fan-out was found in the input.')).toBe(true);
    const stopped = judgedOf(resultOf('partial', { rapidMovement: [] }, [{ code: 'fan-deadline' }]));
    expect(stopped.kept('No fan-in was found in the input.')).toBe(false);
    expect(stopped.kept('No fan-out was found in the input.', ['s1'])).toBe(false);
  });

  it('keeps a part that stopped with a labelled count partial: the figure is accepted with its label and refused stated bare or as exact', () => {
    const counted = judgedOf(resultOf('partial', { fan: [], rapidMovement: [] }, [{ code: 'rapid-movement-limit-steps', count: { quality: 'lowerBound', value: 3, scope: 'not-retrieved' } }]));
    expect(counted.line).toContain('· partial ·');
    expect(counted.line).toContain('≥ 3 left out (rapid movement limit steps) · lower bound');
    expect(counted.line).not.toContain('not covered');
    expect(counted.kept('The analysis left ≥ 3 out.')).toBe(true);
    expect(counted.kept('The analysis left 3 out.')).toBe(false);
    expect(counted.kept('The analysis left exactly 3 out.')).toBe(false);
  });

  it('gives each unit of rapid movement its own line and never adds amounts across units; an answer may state an amount a line gives', () => {
    const counts = [{ name: 'inLinks', count: { quality: 'exact', value: 1, scope: 'members' } }, { name: 'outLinks', count: { quality: 'exact', value: 1, scope: 'members' } }];
    const moves = [{ node: z, unit: 'xu', moved: { value: '95', unit: 'xu' }, counts }, { node: z, unit: 'yu', moved: { value: '40', unit: 'yu' }, counts }];
    const starter = analysisReadOf('flow_summary', JSON.stringify({ status: 'ok', output: { fanIn: [], fanOut: [], rapidMovement: moves, skipped: { fan: [], rapidMovement: [] } }, citations: [{ kind: 'coverage', key: 'c1' }], coverage }), [SIZE]);
    if (starter === undefined) throw new Error('the result is not a usable result');
    const { assembled } = assembleResults([{ tool: 'byId', result: product }, { tool: 'flow_summary', starter }]);
    const lines = [...assembled.lines.entries()];
    const xu = lines.find(([, line]) => line.includes('rapid movement of 95 xu'));
    const yu = lines.find(([, line]) => line.includes('rapid movement of 40 yu'));
    expect(xu?.[0]).toBeDefined();
    expect(yu?.[0]).toBeDefined();
    expect(xu?.[0]).not.toBe(yu?.[0]);
    expect(lines.map(([, line]) => line).join('\n')).not.toMatch(/\b135\b/u);
    const checked = checkedTextOf(assembled);
    const kept = (sentence: string, cites: string[]) => judgeSentences([{ text: sentence, cites }], checked).kept.length === 1;
    expect(kept('Element Z passed on 95 xu within the window.', ['r1', xu?.[0] ?? 'none'])).toBe(true);
    expect(kept('Element Z passed on 135 xu within the window.', ['r1', xu?.[0] ?? 'none', yu?.[0] ?? 'none'])).toBe(false);
  });

  it('says a part that completed with no finding found none in the input, exact within the input', () => {
    const none = judgedOf(resultOf('ok', { fan: [], rapidMovement: [] }));
    expect(none.line).toContain('rapid movement: 0 · exact within the input · rapid movement: none found in the input');
    expect(none.kept('The analysis found 0 rapid movements in the input read.')).toBe(true);
  });
});
