import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import type { AgentRun } from '@neburyx/ee-assistant-agent';
import { STEP_ACTION } from '@neburyx/ee-assistant-agent';
import { parseAuditDetail } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { askRunResultSchema } from '@neburyx/contracts';
import { BODY, VIEW_BODY, V, answerOf, expandResult, nodeOf, ok, rig } from '../testing/assistant-rig.js';
import { TURN_CLOSED_ACTION } from './turn-audit.js';
import { offeredTwiceFailures } from './starter-offering.js';
import { productStarterOffer } from './starter-production.js';
import { readAssistantSettings } from './settings.js';

afterAll(removeAskFolders);

const VIEW = ok('{"route":"view"}');
const TWINS = [
  { starter: 'search_entities', product: 'search' },
  { starter: 'find_paths', product: 'shortest-paths' },
] as const;

const offer = () => {
  const read = readAssistantSettings({});
  if (!read.ok) throw new Error('the default settings are not valid');
  return productStarterOffer({ settings: () => read.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined });
};
const exact = (value: number) => ({ quality: 'exact' as const, value, scope: 'test' });
const searchResult = () => ({ templateId: 'search', result: { sourceId: 'demo', exact: [], exactMatches: [], facets: [], filters: [], cap: 25, searchable: true, counts: { exact: exact(0) }, disabledTypes: [], related: { hits: [], count: exact(0), searchable: true, disabledTypes: [] }, evidence: { hits: [], count: exact(0), searchable: true, disabledRelationshipTypes: [] }, failures: [], dropped: { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 }, warnings: [], elapsedMs: 1 } }) as never;
const pathsResult = () => {
  const [a, b] = [nodeOf('A-1'), nodeOf('A-2')];
  const edge = { ref: { sourceId: 'demo', type: V.links[0], from: 'A-1', to: 'A-2', stableId: 'e-1' }, from: a.ref, to: b.ref, type: V.links[0], direction: 'out', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] };
  return askRunResultSchema.parse({ templateId: 'shortest-paths', result: { status: 'ok', paths: [{ hops: 1, steps: [{ from: a.ref, to: b.ref, relationshipType: V.links[0], evidenceRefs: [] }] }], nodes: [a, b], edges: [edge], capReached: false, partial: false, elapsedMs: 1, warnings: [] } });
};
const answer = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } };

describe('a read that a starter tool could also make is made by the product tool', () => {
  it('offers the product tools of the three twins under their own names and no starter twin, under its name or an alias', async () => {
    let run: AgentRun | undefined;
    const model = fakeModel().respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, starter: offer(), onRun: (ran) => (run = ran) } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    const names = run?.offered[0] ?? [];
    for (const twin of ['search', 'expand', 'shortest-paths']) expect(names).toContain(twin);
    for (const twin of ['search_entities', 'find_paths', 'expand_starter', 'search_starter']) expect(names).not.toContain(twin);
    expect(names).toContain('get_elements');
    expect(offeredTwiceFailures(names)).toEqual([]);
  });

  it('refuses a call to the name of a starter twin as not offered, with one event and nothing read', async () => {
    const model = fakeModel().respondWithTools(TWINS.map((twin) => ({ name: twin.starter, args: {} }))).respondWithTools([{ name: 'view', args: {} }]).respondWithTools([answer]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8, starter: offer() } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    const steps = r.events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step);
    expect(steps.filter((step) => step?.tool !== 'view').map((step) => [step?.tool, step?.outcome])).toEqual(TWINS.map(() => ['unknown', 'not-offered']));
    // nothing was read for the refused calls: the gate ran no template and read no element beyond the view's own
    expect(r.runs).toHaveLength(0);
    expect(r.elementReads).toHaveLength(1);
  });

  it('gives the model the same sentence for a twin name as for any tool it was not offered', async () => {
    const model = fakeModel().respondWithTools([{ name: 'find_paths', args: {} }]).respondWithTools([{ name: 'view', args: {} }]).respondWithTools([answer]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 8, starter: offer() } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    const calls = (model as unknown as { calls?: { messages: { type?: string; content: unknown }[] }[] }).calls ?? [];
    expect(JSON.stringify(calls.at(-1)?.messages)).toContain('This tool is not available now.');
  });

  it('runs a search through the product tool with the entity type and the text as bounded values of the gate\'s template, never as query text', async () => {
    const model = fakeModel()
      .respondWithTools([{ name: 'view', args: {} }])
      .respondWithTools([{ name: 'search', args: { entityType: V.anchor, text: 'A-1' } }])
      .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: 'The search found nothing.', cites: ['s1'] }] }] } }])
      .respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 6, maxInputTokens: 200_000, starter: offer() }, loopSteps: 3, run: () => ({ status: 'ok', result: searchResult() }) });
    const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY)));
    expect(outcome).toMatchObject({ status: 'answered', reads: [{ tool: 'view' }, { tool: 'search', quality: 'exact' }], citations: expect.arrayContaining([expect.objectContaining({ key: 's1', kind: 'read' })]) });
    expect(r.runs[0]?.asked).toEqual({ templateId: 'search', params: { entityTypes: [V.anchor], text: 'A-1' } });
  });

  it('runs a path search through the product tool with the bounds the gate is given, the one relationship type it accepts, and a keyed line of its own', async () => {
    const model = fakeModel()
      .respondWithTools([{ name: 'view', args: {} }])
      .respondWithTools([{ name: 'shortest-paths', args: { fromType: V.anchor, fromId: 'A-1', toType: V.anchor, toId: 'A-2', relType: V.links[0] } }])
      .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `The path search found one path between ${V.title} A-1 and ${V.title} A-2.`, cites: ['n1', 'n2', 's1'] }] }] } }])
      .respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 6, maxInputTokens: 200_000, starter: offer() }, loopSteps: 3, run: () => ({ status: 'ok', result: pathsResult() }) });
    const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY)));
    expect(outcome).toMatchObject({ status: 'answered', reads: [{ tool: 'view' }, { tool: 'shortest-paths', quality: 'exact' }] });
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0]?.asked).toMatchObject({ templateId: 'shortest-paths', params: { relTypes: [V.links[0]], maxHops: 3, limit: 10 } });
  });

  it('answers an expansion through the product tool and the gate, citing its keyed line with the count label as the line writes it', async () => {
    const nodes = ['A-1', 'A-2', 'A-3'].map((id) => nodeOf(id, `${V.title} ${id}`));
    const keys = nodes.map((node) => JSON.stringify(['node', node.ref.sourceId, node.ref.entityType, node.ref.stableId]));
    const model = fakeModel()
      .respondWithTools([{ name: 'view', args: {} }])
      .respondWithTools([{ name: 'expand', args: { entityType: V.anchor, stableId: 'A-1', neighborType: V.anchor } }])
      .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `The read of the neighbours of ${V.title} A-1 returned 2 matches shown, exact.`, cites: ['n1', 's1'] }] }] } }])
      .respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 6, maxInputTokens: 200_000, starter: offer() }, viewNodes: nodes, loopSteps: 3, run: () => ({ status: 'ok', result: expandResult() }) });
    const outcome = await answerOf(r.route.handler(r.request({ ...BODY, viewElementKeys: keys })));
    expect(outcome).toMatchObject({ status: 'answered', blocks: [{ kind: 'sentences', sentences: [{ cites: ['n1', 's1'] }] }], reads: [{ tool: 'view' }, { tool: 'expand', quality: 'exact' }] });
    expect(r.runs).toHaveLength(1);
  });
});

describe('the starter offer adds no model call to a twin\'s turn', () => {
  const searchScript = () => fakeModel()
    .respondWithTools([{ name: 'view', args: {} }])
    .respondWithTools([{ name: 'search', args: { entityType: V.anchor, text: 'A-1' } }])
    .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: 'The search found nothing.', cites: ['s1'] }] }] } }])
    .respond(new AIMessage('Done.'));
  const pathScript = () => fakeModel()
    .respondWithTools([{ name: 'view', args: {} }])
    .respondWithTools([{ name: 'shortest-paths', args: { fromType: V.anchor, fromId: 'A-1', toType: V.anchor, toId: 'A-2', relType: V.links[0] } }])
    .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `The path search found one path between ${V.title} A-1 and ${V.title} A-2.`, cites: ['n1', 'n2', 's1'] }] }] } }])
    .respond(new AIMessage('Done.'));
  const expandScript = () => fakeModel()
    .respondWithTools([{ name: 'view', args: {} }])
    .respondWithTools([{ name: 'expand', args: { entityType: V.anchor, stableId: 'A-1', neighborType: V.anchor } }])
    .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `The read of the neighbours of ${V.title} A-1 returned 2 matches shown, exact.`, cites: ['n1', 's1'] }] }] } }])
    .respond(new AIMessage('Done.'));
  const measure = async (script: () => ReturnType<typeof fakeModel>, result: () => never, starter: boolean) => {
    const model = script();
    const r = await rig({ reply: VIEW, agent: { model, maxCalls: 6, maxInputTokens: 200_000, ...(starter ? { starter: offer() } : {}) }, loopSteps: 3, run: () => ({ status: 'ok', result: result() }) });
    const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY)));
    const closed = r.events.find((event) => event.action === TURN_CLOSED_ACTION)?.detail as { turn: { modelCalls: number } };
    return { loop: (model as unknown as { calls: unknown[] }).calls.length, audited: closed.turn.modelCalls, outcome };
  };
  it.each([
    ['search', searchScript, searchResult, 's1'],
    ['shortest-paths', pathScript, pathsResult, 's1'],
    ['expand', expandScript, expandResult, 's1'],
  ] as const)('makes the same calls in the loop and the closing audit with the offer as without it, and keeps the citation of the read: %s', async (_name, script, result, key) => {
    const without = await measure(script, result as () => never, false);
    const withOffer = await measure(script, result as () => never, true);
    expect(withOffer.loop).toBe(without.loop);
    expect(withOffer.audited).toBe(without.audited);
    expect(JSON.stringify(withOffer.outcome)).toContain(`"key":"${key}"`);
  });
});
