import type { AiNotesCapability, AuditEvent, CaseSummarizer, ExtensionRequest, GraphNode, ScreeningRoles, WatchlistInfo, WatchlistsCapability } from '@neburyx/contracts';
import { SCREENING_LINE, parseAuditDetail } from '@neburyx/contracts';
import { STEP_ACTION, type AgentRun } from '@neburyx/ee-assistant-agent';
import { AIMessage, KNOWN_REMOVED_FRAMEWORK_TOOLS, fakeModel, toolListFailures } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { BODY, VIEW_BODY, VIEW_KEYS, V, answerOf, heavyResult, offerOf, ok, okResult, rig, routeAsk, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { ALLOWED_TOOL_NAMES } from '../testing/tool-allowlist.js';
import { ceilingsOf } from './host-ceilings.js';
import { screeningOfferOf, type ScreeningTurnOptions } from './screening-offer.js';
import { SCREEN_LIST_TOOL } from './screen-list.js';
import { readAssistantSettings } from './settings.js';
import { createScreeningStore, type ScreeningStore } from './screening-store.js';

afterAll(removeAskFolders);

const SOURCE = 'demo';
const notes: AiNotesCapability = { append: () => Promise.reject(new Error('no')), canWrite: () => Promise.resolve(undefined), read: () => Promise.resolve({ entries: [], version: 1, save: { state: 'unsaved', savedAt: null } }) };
const summarizer: CaseSummarizer = { maxElements: 300, availability: () => ({ available: true }), summarize: () => Promise.reject(new Error('no')) };
const PATTERN = offerOf('11111111-1111-4111-8111-111111111111', 'Mine');
const LISTED = 'Quillon Marrow';
const info: WatchlistInfo = { listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, sha256: 'c'.repeat(64), entryCount: { quality: 'exact', value: 1, scope: 'entries in the list' }, loadedAt: '2026-12-01T00:00:00.000Z', identifierKinds: [] };
const watchlists = (lists: readonly WatchlistInfo[] = [info]): WatchlistsCapability => ({
  lists: () => lists,
  screen: (request) => ({ ok: true, value: { matches: (request.names ?? []).some((value) => value === LISTED) ? [{ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, entryId: 'e1', term: { kind: 'name', index: 0 }, matcher: { id: 'm', version: '1' }, score: 1, reasons: [{ code: 'exact' }], explanation: 'The terms agree.' }] : [], matched: { quality: 'exact', value: 0, scope: 'input' }, scanned: 1, complete: true } }),
});
const roles = new Map<string, ScreeningRoles>([[V.anchor, { names: ['lbl'], identifiers: [] }]]);
const element = (id: string): GraphNode => ({ ref: { sourceId: SOURCE, entityType: V.anchor, stableId: id }, display: { title: V.titleOf(id), type: V.anchor }, properties: [{ key: 'lbl', dataClass: 'text', masked: false, value: LISTED }], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });

/** A store that counts what the turn did with it. */
function watched(): { readonly store: ScreeningStore; readonly calls: string[] } {
  const store = createScreeningStore();
  const calls: string[] = [];
  return { calls, store: { put: (binding, run, options) => (calls.push('put'), store.put(binding, run, options)), release: (id) => (calls.push('release'), store.release(id)), variantOf: (id) => store.variantOf(id), drop: (id) => (calls.push('drop'), store.drop(id)), find: (id, asked) => store.find(id, asked) } };
}

const defaults = (() => {
  const read = readAssistantSettings({});
  if (!read.ok) throw new Error('the defaults of the settings are not valid');
  return read.settings;
})();
const screenings = (store: ScreeningStore, loopSteps = 4): ScreeningTurnOptions => ({ store: () => store, settings: () => ({ ceilings: ceilingsOf({ ...defaults, maxSteps: loopSteps }), comparisons: 1_000_000, matchCap: 10 }) });

const view = { name: 'view', args: {} };
const screen = { name: SCREEN_LIST_TOOL, args: { elements: ['n1', 'n2'] } };
const answer = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } };
const stepsOf = (events: readonly AuditEvent[]) => events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step);

async function turn(script: (model: ReturnType<typeof fakeModel>) => ReturnType<typeof fakeModel>, over: RigOptions & { readonly request?: Partial<ExtensionRequest> } = {}) {
  const sent: string[][] = [];
  const model = script(fakeModel());
  const original = model.bindTools.bind(model);
  model.bindTools = ((tools: Parameters<typeof original>[0]) => {
    sent.push(tools.map((entry) => ('name' in entry ? String(entry.name) : '')).sort());
    return original(tools);
  }) as typeof model.bindTools;
  let run: AgentRun | undefined;
  const { request: requestOver, ...rest } = over;
  const r = await rig({ reply: ok('{"route":"view"}'), viewNodes: [element('A-1'), element('A-2')], agent: { model, maxCalls: 8, onRun: (ran) => (run = ran) }, ...rest });
  const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY, { watchlists: watchlists(), screeningRoles: () => roles, ...requestOver }))).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { r, sent, run, outcome };
}

describe('screening offered to the model of a turn', () => {
  it('is not offered when the turn is not set up for screening, so no model could run it before this registration', async () => {
    const { sent, run } = await turn((model) => model.respond(new AIMessage('Done.')));
    expect(sent[0]).not.toContain(SCREEN_LIST_TOOL);
    expect(run?.assembled[0]).not.toContain(SCREEN_LIST_TOOL);
  });

  it('fails the turn, with no model call, where the policy could not answer for the decision a screening would be bound to', async () => {
    const { store, calls } = watched();
    const fault = Object.assign(new Error('the policy could not answer'), { code: 'INTERNAL_ERROR' });
    const { sent, outcome } = await turn((model) => model.respond(new AIMessage('Done.')), { screening: screenings(store), request: { policyVersion: () => Promise.reject(fault) } });

    expect(outcome).toEqual({ error: fault });
    expect([sent, calls]).toEqual([[], []]);
  });

  it('is offered as a tool of the allowlist once everything it stands on is there', async () => {
    const { store } = watched();
    const { sent, run } = await turn((model) => model.respond(new AIMessage('Done.')), { screening: screenings(store), patterns: [PATTERN], typology: ['A line of the typology'], request: { aiNotes: notes, caseSummarizer: summarizer } });
    const allowed = [...ALLOWED_TOOL_NAMES, SCREEN_LIST_TOOL];
    expect(toolListFailures({ allowed, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: run?.assembled ?? [], sent, requireAllOnFirst: true })).toEqual([]);
    expect([...(sent[0] ?? [])].sort()).toEqual([...allowed].sort());
  });

  it.each([
    ['no list is loaded', { watchlists: watchlists([]) }],
    ['no list is configured', { watchlists: undefined }],
    ['the mapping declares nothing to screen', { screeningRoles: () => new Map<string, ScreeningRoles>() }],
    ['the mapping cannot say what to screen', { screeningRoles: undefined }],
  ])('is not offered when %s', async (_label, request) => {
    const { store } = watched();
    const { sent } = await turn((model) => model.respond(new AIMessage('Done.')), { screening: screenings(store), request: request as Partial<ExtensionRequest> });
    expect(sent[0]).not.toContain(SCREEN_LIST_TOOL);
  });

  it('is not offered when a product tool holds the name: the product tool keeps it', () => {
    const { store } = watched();
    const offer = (reserved: readonly string[]) =>
      screeningOfferOf({ options: screenings(store), scope: { request: { principalId: 'p-1', watchlists: watchlists(), screeningRoles: () => roles, signal: new AbortController().signal } as unknown as ExtensionRequest, sourceId: SOURCE, investigationId: 'inv-1', mask: false } as never, ledger: {} as never, durable: () => undefined, signal: new AbortController().signal, deadline: new AbortController().signal, reserved, stepsTaken: () => 0, maxSteps: 4 });
    expect(offer(['view', 'answer'])?.tool.name).toBe(SCREEN_LIST_TOOL);
    expect(offer(['view', 'answer', SCREEN_LIST_TOOL])).toBeUndefined();
  });
});

describe('a turn in which the model screens elements', () => {
  it('writes the event of the step, releases the result only after it, and keeps the result for the person who ran it', async () => {
    const { store, calls } = watched();
    const { r, outcome } = await turn((model) => model.respondWithTools([view]).respondWithTools([screen]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(store) });
    expect(outcome).toMatchObject({ value: { status: 'answered' } });
    const steps = stepsOf(r.events);
    expect(steps.map((step) => [step?.tool, step?.kind, step?.outcome])).toEqual([['view', 'view', 'ok'], [SCREEN_LIST_TOOL, 'screening', 'ok']]);
    expect(steps[1]?.lists).toEqual([{ listId: 'list-one', sha256: 'c'.repeat(64) }]);
    expect(calls).toEqual(['put', 'release']);
    const written = JSON.stringify(r.events.filter((event) => event.action === STEP_ACTION));
    for (const hidden of [LISTED, 'The terms agree.', 'An invented list']) expect(written).not.toContain(hidden);
  });

  it('forgets the result and ends the turn when the event of the step cannot be stored', async () => {
    const { store, calls } = watched();
    const { r, outcome } = await turn((model) => model.respondWithTools([view]).respondWithTools([screen]).respondWithTools([answer]).respond(new AIMessage('Done.')), {
      screening: screenings(store),
      sinkRejects: (event) => event.action === STEP_ACTION && parseAuditDetail(event.detail).step?.kind === 'screening',
    });
    expect(outcome).toHaveProperty('error');
    expect(calls).toEqual(['put', 'drop']);
    expect(stepsOf(r.events).map((step) => step?.kind)).toEqual(['view']);
  });

  it('writes the event of a call the loop refused for its arguments, as a screening step with the fields named and no read', async () => {
    const { store, calls } = watched();
    const { r } = await turn((model) => model.respondWithTools([view]).respondWithTools([{ name: SCREEN_LIST_TOOL, args: { elements: ['n1', 'n2'], listIds: ['x'] } }]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(store) });
    const refused = stepsOf(r.events).find((step) => step?.tool === SCREEN_LIST_TOOL);
    expect(refused).toMatchObject({ kind: 'screening', outcome: 'invalid-arguments', fields: ['arguments'] });
    expect(calls).toEqual([]);
  });

  it('counts its step with the turn’s others against the step limit, and refuses the read after it with the ceiling named', async () => {
    const { store } = watched();
    const { r } = await turn((model) => model.respondWithTools([view]).respondWithTools([screen]).respondWithTools([view]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(store, 2), loopSteps: 2 });
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['view', 'ok'], [SCREEN_LIST_TOOL, 'ok'], ['view', 'over-ceiling']]);
  });
});

describe('the line the server writes when screening ran in the turn', () => {
  const script = (model: ReturnType<typeof fakeModel>) => model.respondWithTools([view]).respondWithTools([screen]).respondWithTools([answer]).respond(new AIMessage('Done.'));
  const modelsOf = { current: undefined as ReturnType<typeof fakeModel> | undefined };
  const capturing = (model: ReturnType<typeof fakeModel>) => {
    modelsOf.current = script(model);
    return modelsOf.current;
  };

  it('adds no line and no ID when the event of the step cannot be stored: the turn ends with the refusal and the ID is dropped', async () => {
    const { store, calls } = watched();
    const { outcome } = await turn(script, { screening: screenings(store), sinkRejects: (event) => event.action === STEP_ACTION && parseAuditDetail(event.detail).step?.kind === 'screening' });
    expect(outcome).toHaveProperty('error');
    expect(JSON.stringify(outcome)).not.toContain(SCREENING_LINE);
    expect(calls).toEqual(['put', 'drop']);
  });

  it('adds no line to a turn that did not screen', async () => {
    const { store } = watched();
    const { outcome } = await turn((model) => model.respondWithTools([view]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(store) });
    expect(outcome).toMatchObject({ value: { status: 'answered' } });
    expect(JSON.stringify(outcome)).not.toContain(SCREENING_LINE);
    expect(outcome).not.toHaveProperty('value.screenings');
  });

  it('adds the fixed line and the ID of the stored screening after its event is stored, and the model is never told either', async () => {
    const { store } = watched();
    const { outcome } = await turn(capturing, { screening: screenings(store) });
    expect(outcome).toMatchObject({ value: { status: 'answered', screenings: [{ line: SCREENING_LINE }] } });
    const id = (outcome as unknown as { value: { screenings: { screeningId: string }[] } }).value.screenings[0]?.screeningId ?? '';
    expect(store.find(id, { userId: 'p-1', investigationId: 'inv-1', sourceId: SOURCE })).toBeDefined();
    // every message of every model call of the turn: system prompt, context, and the result of each tool
    const everySent = JSON.stringify((modelsOf.current?.calls ?? []).flatMap((call) => call.messages.map((message) => message.content)));
    expect(everySent.length).toBeGreaterThan(0);
    // the opaque ID is the one thing of a screening the model reads, in the result of its own step (DX3); the line, the lists and every value are never sent
    for (const hidden of [SCREENING_LINE, 'An invented list', 'list-one', 'The terms agree.', 'c'.repeat(64)]) expect(everySent).not.toContain(hidden);
  });

  const idsOf = (outcome: unknown): string[] => ((outcome as { value?: { screenings?: { screeningId: string }[] } }).value?.screenings ?? []).map((note) => note.screeningId);

  it('points to every screening the turn ran, in order, not only the last', async () => {
    const { store } = watched();
    const { outcome } = await turn((model) => model.respondWithTools([view]).respondWithTools([screen]).respondWithTools([screen]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(store, 6), loopSteps: 6 });
    const ids = idsOf(outcome);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(store.find(id, { userId: 'p-1', investigationId: 'inv-1', sourceId: SOURCE })).toBeDefined();
  });

  it('points to the screenings of a turn that reached a limit, whose answer is the stop sentence', async () => {
    const { store } = watched();
    const model = fakeModel().respondWithTools([view]).respondWithTools([screen]).respondWithTools([view]).respondWithTools([view]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: ok('{"route":"view"}'), viewNodes: [element('A-1'), element('A-2')], agent: { model, maxCalls: 5 }, screening: screenings(store, 6), loopSteps: 6 });
    const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY, { watchlists: watchlists(), screeningRoles: () => roles })));
    expect(outcome).toMatchObject({ status: 'limit', screenings: [{ line: SCREENING_LINE }] });
  });

  it('points, after the analyst decides, to the screening that ran before the wait and to those after it', async () => {
    const { store } = watched();
    const pending = createMemoryAssistantPendingStore();
    const model = fakeModel().respondWithTools([view]).respondWithTools([screen]).respondWithTools([{ name: 'shared', args: { id: 'A-9' } }]).respondWithTools([screen]).respondWithTools([answer]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: ok('{"route":"view"}'), viewNodes: [element('A-1'), element('A-2')], agent: { model, maxCalls: 10 }, screening: screenings(store, 8), loopSteps: 8, pending, run: (continuing: boolean) => ({ status: 'ok' as const, result: continuing ? okResult() : heavyResult() }) });
    const first = await answerOf(r.route.handler(r.request(VIEW_BODY, { watchlists: watchlists(), screeningRoles: () => roles })));
    if (first.status !== 'confirmation') throw new Error(`not waiting: ${JSON.stringify(first).slice(0, 200)}`);
    expect(first.screenings).toHaveLength(1);
    const before = first.screenings?.[0]?.screeningId;
    const decided = await answerOf(r.route.handler(r.request({ ...BODY, ...VIEW_BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } }, { watchlists: watchlists(), screeningRoles: () => roles })));
    const ids = ((decided as { screenings?: { screeningId: string }[] }).screenings ?? []).map((note) => note.screeningId);
    expect(ids[0]).toBe(before);
    expect(ids.length).toBeGreaterThanOrEqual(1);
  });

  it('points to the screening of a turn that screened and then gave no answer, whose reply is the fixed sentence that nothing could be answered', async () => {
    const { store } = watched();
    const { outcome } = await turn((model) => model.respondWithTools([view]).respondWithTools([screen]).respond(new AIMessage('I looked.')), { screening: screenings(store) });
    expect(outcome).toMatchObject({ value: { status: 'not-answered', screenings: [{ line: SCREENING_LINE }] } });
  });

  it('screens the elements the tokens of the result the model read name, and refuses a raw view key', async () => {
    const { store } = watched();
    const { r } = await turn((model) => model.respondWithTools([view]).respondWithTools([screen]).respondWithTools([{ name: SCREEN_LIST_TOOL, args: { elements: VIEW_KEYS } }]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(store) });
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['view', 'ok'], [SCREEN_LIST_TOOL, 'ok'], [SCREEN_LIST_TOOL, 'refused']]);
  });

  it('names only the keys of the result the model saw: the keys a view read of the same reply gives are not yet known to it', async () => {
    const { store, calls } = watched();
    const { r } = await turn((model) => model.respondWithTools([{ name: 'byId', args: { id: 'A-2' } }]).respondWithTools([view, { name: SCREEN_LIST_TOOL, args: { elements: ['n2'] } }]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(store) });
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['byId', 'ok'], ['view', 'ok'], [SCREEN_LIST_TOOL, 'refused']]);
    expect(calls).toEqual([]);
  });

  it('keeps a finished screening with the policy version of the person\'s decision on the source', async () => {
    const { store } = watched();
    const bindings: Parameters<ScreeningStore['put']>[0][] = [];
    const recording: ScreeningStore = { ...store, put: (binding, run, options) => (bindings.push(binding), store.put(binding, run, options)) };
    await turn((model) => model.respondWithTools([view]).respondWithTools([screen]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(recording), request: { policyVersion: () => Promise.resolve('investigator.g2.s0.m0') } });
    expect(bindings.map((binding) => binding.policyVersion)).toEqual(['investigator.g2.s0.m0']);
  });

  it('screens the element of an earlier read by the key the model saw for it, though a view read of the same reply renumbers the keys', async () => {
    const { store } = watched();
    const put: { elements: readonly { readonly key: string; readonly state: string }[] }[] = [];
    const recording: ScreeningStore = { ...store, put: (binding, run, options) => (put.push(run), store.put(binding, run, options)) };
    const { r } = await turn((model) => model.respondWithTools([{ name: 'byId', args: { id: 'A-2' } }]).respondWithTools([view, { name: SCREEN_LIST_TOOL, args: { elements: ['r1'] } }]).respondWithTools([answer]).respond(new AIMessage('Done.')), { screening: screenings(recording), viewNodes: [element('A-1')] });
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['ok', 'ok', 'ok']);
    // r1 named the entity of the earlier read when the model saw it; the view of the same reply holds only that entity, so r1 now names another one, and the screening still holds that entity, never another
    expect(put.map((run) => run.elements.map((element) => [element.key, element.state]))).toEqual([[[JSON.stringify(['node', SOURCE, V.anchor, 'A-1']), 'partly-screened']]]);
  });
});
