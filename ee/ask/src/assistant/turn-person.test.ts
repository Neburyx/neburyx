import { ExtensionRefusal, SUMMARY_DEFAULTS, type AiNotesCapability, type CaseSummarizer, type ExtensionRequest, type ScreeningRoles, type WatchlistsCapability } from '@neburyx/contracts';
import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { BODY, V, VIEW_BODY, answerOf, ok, rig, routeAsk, type Rig, type RigOptions } from '../testing/assistant-rig.js';
import { ceilingsOf } from './host-ceilings.js';
import { SCREEN_LIST_TOOL } from './screen-list.js';
import { createMemoryAssistantRunStore } from './run-store.js';
import { createScreeningStore } from './screening-store.js';
import { STEP_PART_ACTION } from './steps.js';
import { TURN_CLOSED_ACTION } from './turn-audit.js';
import { readAssistantSettings } from './settings.js';
import { productStarterOffer } from './starter-production.js';

afterAll(removeAskFolders);

/** A person whose access the test takes away: every look made from then on refuses. */
function person(): { readonly lose: () => void; readonly confirmPerson: () => Promise<void> } {
  let gone = false;
  return {
    lose: () => void (gone = true),
    confirmPerson: () => (gone ? Promise.reject(new ExtensionRefusal({ code: 'ACCESS_DENIED' })) : Promise.resolve()),
  };
}

const read = readAssistantSettings({});
if (!read.ok) throw new Error('the default settings are not valid');
const { settings } = read;

async function turn(who: ReturnType<typeof person>, options: RigOptions, body: unknown = BODY, over: Partial<ExtensionRequest> = {}): Promise<{ readonly r: Rig; readonly code: string | undefined; readonly value: unknown }> {
  const r = await rig(options);
  return answerOf(r.route.handler(r.request(body, { confirmPerson: who.confirmPerson, ...over }))).then(
    (value) => ({ r, code: undefined, value }),
    (error: unknown) => ({ r, code: error instanceof ExtensionRefusal ? error.code : String(error), value: undefined }),
  );
}

/** The router's reply, after which the person's access is gone: the change lands while the model is deciding. */
const losing = (who: ReturnType<typeof person>, reply: ReturnType<typeof ok>) => () => {
  who.lose();
  return reply;
};

const call = (name: string, args: Record<string, unknown> = {}) => new AIMessage({ content: '', tool_calls: [{ name, args, id: name, type: 'tool_call' }] });

/** An agent turn whose model calls the tools in order; the person's access is gone once the model has decided on the last of them. */
function deciding(who: ReturnType<typeof person>, ...calls: AIMessage[]) {
  const model = fakeModel();
  calls.forEach((message, index) => {
    model.respond(() => {
      if (index === calls.length - 1) who.lose();
      return message;
    });
  });
  return model.respond(new AIMessage('Done.'));
}

const viewRoute = ok('{"route":"view"}');
const sentences = ok(JSON.stringify({ sentences: [{ text: 'Account A-1 is linked to Account A-2.', cites: ['n1', 'n2'] }] }));
const TYPES = ['widget', 'gadget'] as const;
/** A question over two elements, so that one can be written while the other is asked about. */
const PAIR = { pair: { parameters: ['first', 'second'], template: 'shortest-paths', settings: { ends: [{ entityType: 'widget', stableId: '$first' }, { entityType: 'widget', stableId: '$second' }], relTypes: ['OWNS'], maxHops: 3, limit: 5, direction: 'both' } } };

describe('a read the assistant plans after a model decided on it, for a person whose access is lost while the model decides', () => {
  it('looks up no written value before asking which element was meant', async () => {
    const who = person();
    const reply = ok(JSON.stringify({ route: 'clarify', intent: 'pair', role: 'second', entities: { first: 'K-1' }, candidates: ['c1', 'c2'] }));
    const { r, code } = await turn(who, { reply: losing(who, reply), intents: PAIR, source: ['gadget/K-1'], types: TYPES }, VIEW_BODY);
    expect(code).toBe('ACCESS_DENIED');
    expect(r.sourceReads).toHaveLength(0);
    expect(r.elementReads).toHaveLength(0);
  });

  it('reads no element to ask which one was meant', async () => {
    const who = person();
    const { r, code } = await turn(who, { reply: losing(who, ok('{"route":"ask","intent":"shared","entities":{},"elements":{"id":"c99"}}')) }, VIEW_BODY);
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(0);
  });

  it('reads no title for a clarification the router asked for', async () => {
    const who = person();
    const reply = ok(JSON.stringify({ route: 'clarify', intent: 'shared', role: 'id', entities: {}, candidates: ['c1', 'c2'] }));
    const { r, code } = await turn(who, { reply: losing(who, reply) }, VIEW_BODY);
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(0);
  });

  it('reads nothing of the view for the overview beside a refusal of a verdict', async () => {
    const who = person();
    const { r, code } = await turn(who, { reply: losing(who, ok('{"route":"refuse","cause":"verdict"}')), overview: sentences, view: sentences }, VIEW_BODY);
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(0);
  });

  it('reads nothing of the view for the answer from it', async () => {
    const who = person();
    const { r, code } = await turn(who, { reply: losing(who, viewRoute), view: sentences }, VIEW_BODY);
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(0);
  });

  it('reads nothing when the agent’s model asked for the view', async () => {
    const who = person();
    const { r, code } = await turn(who, { reply: viewRoute, agent: { model: deciding(who, call('view')) } }, VIEW_BODY);
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(0);
  });

  it('rebuilds no note of the person when the agent’s model asked for them', async () => {
    const who = person();
    const ref = { sourceId: 'demo', entityType: V.anchor, stableId: 'A-1' };
    const entry = { tokenId: 't-1', generatedBy: 'person-1', modelRef: 'configured-model', promptId: 'case-summary', promptVersion: '1', generatedAt: '2026-01-01T00:00:00.000Z', wordListVersion: 2, label: 'AI-drafted', sentences: [{ text: 'Listed once.', placeholders: [], cites: [{ key: 'n1', kind: 'entity', ref }] }], inputRefs: [{ key: 'n1', kind: 'entity', ref }] };
    const aiNotes = { append: () => Promise.reject(new Error('no')), canWrite: () => Promise.resolve(undefined), read: () => Promise.resolve({ entries: [entry], version: 1, save: { state: 'unsaved', savedAt: null } }) } as unknown as AiNotesCapability;
    const { r, code } = await turn(who, { reply: viewRoute, agent: { model: deciding(who, call('ai-notes')) } }, VIEW_BODY, { aiNotes });
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(0);
  });

  it('reads nothing and drafts no summary when the agent’s model asked for one', async () => {
    const who = person();
    let drafted = 0;
    const caseSummarizer: CaseSummarizer = { availability: () => ({ available: true }), maxElements: SUMMARY_DEFAULTS.maxElements, summarize: () => ((drafted += 1), Promise.reject(new Error('not to be reached'))) };
    const { r, code } = await turn(who, { reply: viewRoute, agent: { model: deciding(who, call('ai-summary')) } }, VIEW_BODY, { caseSummarizer });
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(0);
    expect(drafted).toBe(0);
  });

  it('reads no element by key when the agent’s model asked for one', async () => {
    const who = person();
    const starter = productStarterOffer({ settings: () => settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined });
    const { r, code } = await turn(who, { reply: viewRoute, agent: { model: deciding(who, call('view'), call('get_elements', { keys: ['n1'] })), starter } }, VIEW_BODY);
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(1);
  });

  it('screens no element when the agent’s model asked for a screening', async () => {
    const who = person();
    const store = createScreeningStore();
    const stored: string[] = [];
    const screening = { store: () => ({ ...store, put: (...args: Parameters<typeof store.put>) => (stored.push('put'), store.put(...args)) }), settings: () => ({ ceilings: ceilingsOf(settings), comparisons: 1000, matchCap: 10 }) };
    const watchlists = { lists: () => [{ listId: 'l1', version: '1', provenance: 'test', sha256: 'a'.repeat(64), loadedAt: '2026-01-01T00:00:00Z', entryCount: 1, identifierKinds: [] }] } as unknown as WatchlistsCapability;
    const screeningRoles = (): ReadonlyMap<string, ScreeningRoles> => new Map([[V.anchor, { names: ['lbl'], identifiers: [] }]]);
    const { r, code } = await turn(who, { reply: viewRoute, agent: { model: deciding(who, call('view'), call(SCREEN_LIST_TOOL, { elements: ['n1'] })) }, screening }, VIEW_BODY, { watchlists, screeningRoles });
    expect(code).toBe('ACCESS_DENIED');
    expect(r.elementReads).toHaveLength(1);
    expect(stored).toHaveLength(0);
  });
});

/** A turn that ends on a refused look, once with time to spare and once with its time spent while the look was being made. No look is given for the end of the turn, which would refuse either way and hide what the turn itself answered. */
async function ended(script: (who: ReturnType<typeof person>) => { readonly options: RigOptions; readonly body?: unknown }, expiring: boolean) {
  const who = person();
  const { options, body = BODY } = script(who);
  const store = createMemoryAssistantRunStore();
  const r = await rig({ ...options, runStore: store });
  const confirmPerson = (): Promise<void> =>
    who.confirmPerson().catch((error: unknown) => {
      if (expiring) r.expire();
      throw error;
    });
  const code = await answerOf(r.route.handler(r.request(body, { confirmPerson }))).then(
    (answered) => answered.status as string,
    (error: unknown) => (error instanceof ExtensionRefusal ? error.code : String(error)),
  );
  const closed = r.events.filter((event) => event.action === TURN_CLOSED_ACTION).map((event) => ({ result: event.result, outcome: (event.detail as { readonly turn: { readonly outcome: string } }).turn.outcome }));
  return { code, closed, routerCalls: r.fixture.calls.length, agentCalls: r.events.filter((event) => event.action === 'assistant.agent').length, runs: store.runs.map((run) => run.outcome), elementReads: r.elementReads.length };
}

describe('the turn whose time runs out while a person whose access is lost is being checked', () => {
  it.each([
    ['before a read the agent’s model asked for', (who: ReturnType<typeof person>) => ({ options: { reply: viewRoute, agent: { model: deciding(who, call('view')) } }, body: VIEW_BODY })],
    ['before the agent’s model is called again', (who: ReturnType<typeof person>) => ({ options: { reply: viewRoute, agent: { model: deciding(who, call('view'), new AIMessage('Done.')) }, elementsHold: () => void who.lose() }, body: VIEW_BODY })],
    ['before asking which element was meant', (who: ReturnType<typeof person>) => ({ options: { reply: losing(who, ok(JSON.stringify({ route: 'clarify', intent: 'shared', role: 'id', entities: {}, candidates: ['c1', 'c2'] }))) }, body: VIEW_BODY })],
    ['before asking which element an intent was about', (who: ReturnType<typeof person>) => ({ options: { reply: losing(who, ok('{"route":"ask","intent":"shared","entities":{},"elements":{"id":"c99"}}')) }, body: VIEW_BODY })],
  ])('ends as refused and not as out of time %s', async (_step, script) => {
    const inTime = await ended(script, false);
    const late = await ended(script, true);
    expect(inTime.code).toBe('ACCESS_DENIED');
    expect(late).toEqual(inTime);
    expect(late.closed).toEqual([{ result: 'failed', outcome: 'failed' }]);
  });
});

// the decision on the source reads the same throughout, so only the look at the person can tell
describe('the check of a turn, for a person who changed with the decision on the source as it was', () => {
  it('sends no streamed part for a person who changed while its event was stored', async () => {
    const who = person();
    const phases: string[] = [];
    const emit = (_name: string, part: unknown): void => void phases.push((part as { phase: string }).phase);
    const { code } = await turn(who, { reply: routeAsk('shared', { id: 'A-1' }), sinkHolds: (event) => (event.action === STEP_PART_ACTION ? Promise.resolve().then(who.lose) : undefined) }, BODY, { emit });
    expect(code).toBe('ACCESS_DENIED');
    expect(phases).toEqual(['routing']);
  });

  it('releases no answer for a person who changed during the last model call', async () => {
    const who = person();
    const { code, r } = await turn(who, { reply: viewRoute, view: () => (who.lose(), sentences) }, VIEW_BODY);
    expect(code).toBe('ACCESS_DENIED');
    expect(r.fixture.calls).toHaveLength(2);
  });
});
