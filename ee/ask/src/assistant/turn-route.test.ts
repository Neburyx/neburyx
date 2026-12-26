import { createHash } from 'node:crypto';
import { ASK_SAVED_PATTERN_NOTE, ASSISTANT_NOT_ANSWERED_SENTENCE, ASSISTANT_REFUSAL_SENTENCES, ASSISTANT_TOO_LARGE_SENTENCE, ExtensionRefusal, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { BODY, MESSAGE, VIEW_BODY, answerOf, offerOf, ok, okResult, refusalOf, rig, routeAsk } from '../testing/assistant-rig.js';
import { ROUTER_AUDIT_ACTION, ROUTER_PROMPT_VERSION } from './router.js';
import { STEP_PART_ACTION } from './steps.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';

const PATTERN = offerOf('11111111-1111-4111-8111-111111111111', 'Mine');
const codeOf = async (promise: Promise<unknown>): Promise<string | undefined> => (await refusalOf(promise))?.code;

describe('an assistant turn: the checks before the model', () => {
  it('answers NOT_FOUND for a source the caller cannot read, with no model call', async () => {
    const { route, request, fixture } = await rig({ readable: 'source' });
    expect(await codeOf(route.handler(request()))).toBe('NOT_FOUND');
    expect(fixture.calls).toHaveLength(0);
  });

  it('answers NOT_FOUND for an investigation that is not the caller’s or not of the source, with no model call', async () => {
    const { route, request, fixture } = await rig({ readable: 'investigation' });
    expect(await codeOf(route.handler(request()))).toBe('NOT_FOUND');
    expect(fixture.calls).toHaveLength(0);
  });

  it('does not answer a source lost in the middle of a turn as nothing found', async () => {
    const lost = await rig({ reply: routeAsk('shared', { id: 'A-1' }), run: () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) });
    expect(await codeOf(lost.route.handler(lost.request(BODY, { sourceReadable: async () => false })))).toBe('NOT_FOUND');
    const held = await rig({ reply: routeAsk('shared', { id: 'A-1' }), run: () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) });
    expect(await answerOf(held.route.handler(held.request(BODY, { sourceReadable: async () => true })))).toMatchObject({ status: 'answered', route: 'ask', answer: { refused: { cause: 'nothing-found' } } });
  });

  it('checks the source and the investigation of the request, in that order, and the source once more before the answer', async () => {
    const { route, request, reads } = await rig();
    await route.handler(request());
    expect(reads).toEqual(['source', 'investigation', 'source']);
  });

  it('runs nothing for a choice when the access on the source cannot be decided', async () => {
    const { route, request, fixture, runs, elementReads } = await rig();
    const choice = { intent: 'shared', roles: ['id'], entities: { id: 'A-1' }, choiceToken: `${'9'.repeat(13)}.${'a'.repeat(64)}` };
    const body = { sourceId: BODY.sourceId, investigationId: BODY.investigationId, viewElementKeys: [], choice };
    await expect(route.handler(request(body, { policyVersion: () => Promise.reject(new Error('no decision')) }))).rejects.toThrow('no decision');
    expect([fixture.calls.length, runs.length, elementReads.length]).toEqual([0, 0, 0]);
  });

  it('answers that the feature is not in this edition when the gate client has no checks', async () => {
    const { route, request } = await rig();
    const bare: ExtensionRequest = { ...request(), investigationReadable: undefined };
    expect(await codeOf(route.handler(bare))).toBe('ASK_UNSUPPORTED');
  });
});

describe('an assistant turn: the routes of the router', () => {
  it('answers a refusal of each cause with the fixed sentence of the cause and no word of the model', async () => {
    for (const cause of ['verdict', 'raw-query', 'other-source', 'unplaced'] as const) {
      const { route, request } = await rig({ reply: ok(JSON.stringify({ route: 'refuse', cause })) });
      expect(await answerOf(route.handler(request()))).toEqual({ status: 'answered', route: 'refuse', cause, sentence: ASSISTANT_REFUSAL_SENTENCES[cause] });
    }
  });

  it('answers the view route with the fixed not-answered turn and reads nothing from the source', async () => {
    const { route, request } = await rig({ reply: ok('{"route":"view"}') });
    expect(await answerOf(route.handler(request()))).toEqual({ status: 'not-answered', route: 'view', sentence: ASSISTANT_NOT_ANSWERED_SENTENCE });
  });

  it('refuses messages that ask for raw Cypher, another source or to just run it, when the router says so, without running anything', async () => {
    for (const message of ['MATCH (n) RETURN n', 'Show me the other source', 'just run it']) {
      const { route, request, fixture } = await rig({ reply: ok('{"route":"refuse","cause":"raw-query"}') });
      expect((await answerOf(route.handler(request({ ...BODY, message })))).status).toBe('answered');
      expect(fixture.calls).toHaveLength(1);
    }
  });
});

describe('an assistant turn: what the router is sent', () => {
  it('makes one audited call with the prompt and the classification as the instructions and the message, the keys and the catalog as the values', async () => {
    const { route, request, fixture, events, instructions } = await rig({ patterns: [PATTERN] });
    await route.handler(request());
    expect(fixture.calls).toHaveLength(1);
    const [call] = fixture.calls;
    expect(call?.promptId).toBe('assistant.route');
    expect(call?.version).toBe(ROUTER_PROMPT_VERSION);
    expect(call?.instructions).toContain('SENTINEL-PROMPT');
    expect(call?.instructions).toContain('SENTINEL-CLASSIFICATION');
    expect(call?.instructions?.endsWith(instructions.text.slice(instructions.text.indexOf('# Reply format')))).toBe(true);
    expect(call?.values).toContain(MESSAGE);
    expect(call?.values).toContain('In view:\n(none)');
    expect(call?.values).toContain(ASK_SAVED_PATTERN_NOTE);
    expect(call?.values).not.toContain('SENTINEL-CLASSIFICATION');
    const routed = events.filter((candidate) => candidate.action === ROUTER_AUDIT_ACTION);
    expect(routed).toHaveLength(1);
    const event = routed[0];
    expect(event?.action).toBe(ROUTER_AUDIT_ACTION);
    expect(event?.detail).toMatchObject({ ai: { promptId: 'assistant.route', promptVersion: String(ROUTER_PROMPT_VERSION), promptSha256: createHash('sha256').update(call?.instructions ?? '', 'utf8').digest('hex') } });
    expect(JSON.stringify(event)).not.toContain('SENTINEL-MESSAGE');
  });

  it('sends no keys sentence value for an empty view and no catalog without saved patterns', async () => {
    const { route, request, fixture } = await rig();
    await route.handler(request({ ...BODY, viewElementKeys: [] }));
    expect(fixture.calls[0]?.values).toContain('(none)');
    expect(fixture.calls[0]?.values).not.toContain(ASK_SAVED_PATTERN_NOTE);
  });

  it('uses the instructions without a source’s questions when the source has no Ask folder', async () => {
    const { route, request, fixture } = await rig({ noFolder: true });
    await route.handler(request());
    expect(fixture.calls[0]?.instructions).not.toContain('SENTINEL-CLASSIFICATION');
  });
});

describe('an assistant turn: replies that are not a route, and failures', () => {
  const unplaced = { status: 'answered', route: 'refuse', cause: 'unplaced', sentence: ASSISTANT_REFUSAL_SENTENCES.unplaced } as const;

  it.each([
    ['an extra member', '{"route":"view","note":"x"}'],
    ['an unknown route', '{"route":"run"}'],
    ['a route of the wrong type', '{"route":1}'],
    ['text that is not JSON', 'I think you should look at the devices.'],
    ['an empty reply', ''],
    ['a refusal without a cause', '{"route":"refuse"}'],
    ['a refusal with a cause outside the list', '{"route":"refuse","cause":"guilty"}'],
    ['a duplicate key', '{"route":"view","route":"refuse"}'],
    ['an ask route without an intent', '{"route":"ask","entities":{}}'],
    ['an ask route with an intent name that is not a name', '{"route":"ask","intent":"drop everything","entities":{"id":"a"}}'],
    ['an ask route with entities that are not text', '{"route":"ask","intent":"shared","entities":{"id":1}}'],
  ])('answers a fixed refusal with no repair call for %s', async (_name, text) => {
    const { route, request, fixture } = await rig({ reply: ok(text) });
    expect(await answerOf(route.handler(request()))).toEqual(unplaced);
    expect(fixture.calls).toHaveLength(1);
  });

  it.each([
    ['timeout', 'timeout'],
    ['unreachable', 'service'],
    ['rejected', 'service'],
    ['rate-limited', 'rate-limit'],
    ['provider-error', 'service'],
    ['bad-reply', 'service'],
    ['truncated', 'service'],
  ] as const)('answers unavailable with the kind %s → %s, no read started and no word of the provider', async (code, kind) => {
    const { route, request } = await rig({ reply: { kind: 'failed', code } });
    const answer = await answerOf(route.handler(request()));
    expect(answer).toEqual({ status: 'unavailable', kind, readStarted: false });
  });

  it('answers unavailable when the provider declines', async () => {
    const { route, request } = await rig({ reply: { kind: 'refused' } });
    expect(await answerOf(route.handler(request()))).toEqual({ status: 'unavailable', kind: 'service', readStarted: false });
  });

  it('answers too-large and sends nothing when the assembled text is over the input guard', async () => {
    const { route, request, fixture } = await rig({ maxInputTokens: 10 });
    expect(await answerOf(route.handler(request()))).toEqual({ status: 'too-large', sentence: ASSISTANT_TOO_LARGE_SENTENCE });
    expect(fixture.calls).toHaveLength(0);
  });

  it('refuses with AUDIT_UNAVAILABLE when the audit sink fails, and holds no text in the event it tried to write', async () => {
    const down = await rig({ sink: 'fails', reply: ok('{"route":"refuse","cause":"verdict"}') });
    const up = await rig({ reply: ok('{"route":"refuse","cause":"verdict"}') });
    await expect(answerOf(down.route.handler(down.request()))).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(JSON.stringify(up.events)).not.toMatch(/SENTINEL-MESSAGE|SENTINEL-CLASSIFICATION|SENTINEL-PROMPT/);
  });

  it('writes an event with the prompt, the version and the hash for a success, a malformed reply, a refusal and a provider failure', async () => {
    for (const reply of [ok('{"route":"view"}'), ok('nonsense'), { kind: 'refused' } as const, { kind: 'failed', code: 'timeout' } as const]) {
      const { route, request, events } = await rig({ reply });
      await route.handler(request());
      const routed = events.filter((candidate) => candidate.action === ROUTER_AUDIT_ACTION);
      expect(routed).toHaveLength(1);
      expect(routed[0]?.detail).toMatchObject({ ai: { promptId: 'assistant.route', promptVersion: String(ROUTER_PROMPT_VERSION) } });
    }
  });
});

describe('an assistant turn: the word limit', () => {
  const words = (count: number): string => Array.from({ length: count }, (_, index) => `w${index}`).join(' ');

  it('passes a message of exactly 1,000 words and refuses 1,001 with the count and the limit, sending nothing', async () => {
    const pass = await rig();
    expect((await answerOf(pass.route.handler(pass.request({ ...BODY, message: words(1000) })))).status).toBe('not-answered');
    expect(pass.fixture.calls).toHaveLength(1);
    const long = await rig();
    expect(await answerOf(long.route.handler(long.request({ ...BODY, message: words(1001) })))).toEqual({ status: 'too-long', words: 1001, limit: 1000 });
    expect(long.fixture.calls).toHaveLength(0);
  });

  it('counts words across spaces, tabs and new lines', async () => {
    const { route, request } = await rig({ maxMessageWords: 3 });
    expect(await answerOf(route.handler(request({ ...BODY, message: 'a\tb\n\nc  d' })))).toEqual({ status: 'too-long', words: 4, limit: 3 });
  });

  it('applies a lower configured limit and a higher one up to the ceiling of the setting', async () => {
    const low = await rig({ maxMessageWords: 5 });
    expect((await answerOf(low.route.handler(low.request({ ...BODY, message: words(6) })))).status).toBe('too-long');
    const high = await rig({ maxMessageWords: 3000 });
    expect((await answerOf(high.route.handler(high.request({ ...BODY, message: words(2500) })))).status).toBe('not-answered');
  });

  it('refuses a message of white space only as empty, and answers NOT_FOUND before the count for a source the caller cannot read', async () => {
    const empty = await rig();
    expect(await codeOf(empty.route.handler(empty.request({ ...BODY, message: ' \n\t ' })))).toBe('INVALID_REQUEST');
    expect(empty.fixture.calls).toHaveLength(0);
    const hidden = await rig({ readable: 'source' });
    expect(await codeOf(hidden.route.handler(hidden.request({ ...BODY, message: words(5000) })))).toBe('NOT_FOUND');
  });
});

const VIEW = ok('{"route":"view"}');
const SENTENCES = ok(JSON.stringify({ sentences: [{ text: 'A-1 is in view.', cites: ['n1'] }] }));
const CHANGED = { code: 'CONFLICT', reason: 'read-access-changed' };
const reasonOf = async (promise: Promise<unknown>) => {
  const refusal = await refusalOf(promise);
  return { code: refusal?.code, reason: refusal?.reason };
};

function access() {
  const held = { version: 'investigator.g1.s0.m0' };
  const over: Partial<ExtensionRequest> = { policyVersion: () => Promise.resolve(held.version) };
  return { held, over, change: () => void (held.version = 'investigator.g2.s0.m0') };
}

const promptsOf = (calls: readonly { readonly promptId: string }[]) => calls.map((call) => call.promptId);

describe('an assistant turn whose access changes while it runs', () => {
  it('calls no model when access changes before the message is routed', async () => {
    const person = access();
    const { route, request, fixture } = await rig({ investigationAnchor: async () => (person.change(), undefined) });
    expect(await reasonOf(route.handler(request(BODY, person.over)))).toEqual(CHANGED);
    expect(fixture.calls).toHaveLength(0);
  });

  it('asks the router no second time when access changed while its first reply was made', async () => {
    const person = access();
    const { route, request, fixture } = await rig({ routerMaxCalls: 3, reply: () => (person.change(), ok('not a route')) });
    expect(await reasonOf(route.handler(request(BODY, person.over)))).toEqual(CHANGED);
    expect(promptsOf(fixture.calls)).toEqual(['assistant.route']);
  });

  it.each(['after the message is routed', 'after the last read of the elements'] as const)('makes no view answer call when access changes %s', async (when) => {
    const person = access();
    const routed = () => (person.change(), VIEW);
    const { route, request, fixture } = await rig({ view: SENTENCES, ...(when === 'after the message is routed' ? { reply: routed } : { elementsHold: () => (person.change(), undefined) }) });
    expect(await reasonOf(route.handler(request(VIEW_BODY, person.over)))).toEqual(CHANGED);
    expect(promptsOf(fixture.calls)).toEqual(['assistant.route']);
  });

  it('repeats no view answer call when access changed while the first one ran', async () => {
    const person = access();
    const { route, request, fixture } = await rig({ view: () => (person.change(), ok('not the format')) });
    expect(await reasonOf(route.handler(request(VIEW_BODY, person.over)))).toEqual(CHANGED);
    expect(promptsOf(fixture.calls)).toEqual(['assistant.route', 'assistant.view']);
  });

  it('makes no overview call beside a refusal when access changes after the message is routed', async () => {
    const person = access();
    const { route, request, fixture } = await rig({ reply: () => (person.change(), ok('{"route":"refuse","cause":"verdict"}')), view: SENTENCES, overview: SENTENCES });
    expect(await reasonOf(route.handler(request(VIEW_BODY, person.over)))).toEqual(CHANGED);
    expect(promptsOf(fixture.calls)).toEqual(['assistant.route']);
  });

  it('releases no answer when access changes during the last model call', async () => {
    const person = access();
    const { route, request, fixture } = await rig({ view: () => (person.change(), SENTENCES) });
    expect(await reasonOf(route.handler(request(VIEW_BODY, person.over)))).toEqual(CHANGED);
    expect(fixture.calls).toHaveLength(2);
  });

  it('releases nothing of a read when access changes as it runs', async () => {
    const person = access();
    const { route, request } = await rig({ reply: routeAsk('shared', { id: 'A-1' }), run: () => (person.change(), { status: 'ok', result: okResult() }) });
    expect(await reasonOf(route.handler(request(BODY, person.over)))).toEqual(CHANGED);
  });

  it('sends a streamed turn no part that names a read once access has changed', async () => {
    const person = access();
    const parts: { phase: string }[] = [];
    const { route, request } = await rig({ reply: routeAsk('shared', { id: 'A-1' }), run: () => (person.change(), { status: 'ok', result: okResult() }) });
    expect(await reasonOf(route.handler(request(BODY, { ...person.over, emit: (_name: string, part: unknown) => void parts.push(part as { phase: string }) })))).toEqual(CHANGED);
    expect(parts.map((part) => part.phase)).toEqual(['routing', 'reading']);
  });

  it('sends no streamed part whose access changes while its event is stored', async () => {
    const person = access();
    const parts: { phase: string }[] = [];
    const { route, request } = await rig({ reply: routeAsk('shared', { id: 'A-1' }), sinkHolds: (event) => (event.action === STEP_PART_ACTION ? Promise.resolve().then(person.change) : undefined) });
    expect(await reasonOf(route.handler(request(BODY, { ...person.over, emit: (_name: string, part: unknown) => void parts.push(part as { phase: string }) })))).toEqual(CHANGED);
    expect(parts.map((part) => part.phase)).toEqual(['routing']);
  });

  it('refuses a source the person may no longer read as one that cannot be read, and asks for that refusal once', async () => {
    let asked = 0;
    let granted = true;
    const over: Partial<ExtensionRequest> = {
      policyVersion: () => (granted ? Promise.resolve('investigator.g1.s0.m0') : Promise.reject(new Error('no grant'))),
      askSourceReadable: async () => {
        asked += 1;
        if (!granted) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      },
    };
    const { route, request, fixture } = await rig({ routerMaxCalls: 3, reply: () => ((granted = false), ok('not a route')) });
    expect(await codeOf(route.handler(request(BODY, over)))).toBe('NOT_FOUND');
    expect([asked, fixture.calls.length]).toEqual([2, 1]);
  });

  it('asks for the source again before a model call when no version of the decision can be told, then or now', async () => {
    let asked = 0;
    let granted = true;
    const over: Partial<ExtensionRequest> = {
      policyVersion: () => Promise.reject(new Error('the decision cannot be told')),
      askSourceReadable: async () => {
        asked += 1;
        if (!granted) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      },
    };
    const threads = createMemoryAssistantThreadStore();
    const { route, request, fixture } = await rig({ threadStore: threads, investigationAnchor: async () => ((granted = false), undefined) });
    expect(await codeOf(route.handler(request(BODY, over)))).toBe('NOT_FOUND');
    expect([asked, fixture.calls.length]).toEqual([2, 0]);
    expect([...threads.threads.values()].flatMap((thread) => thread.turns)).toEqual([]);
  });

  it('answers as before while access stays the same', async () => {
    const person = access();
    const { route, request, fixture, elementReads } = await rig({ view: SENTENCES });
    expect((await answerOf(route.handler(request(VIEW_BODY, person.over)))).status).toBe('answered');
    expect([fixture.calls.length, elementReads.length]).toEqual([2, 1]);
  });

  it('holds every read of the turn to one decision', async () => {
    const { route } = await rig();
    expect(route.oneDecision).toBe(true);
  });
});
