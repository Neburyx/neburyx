import { ExtensionRefusal, type AssistantThreadTurnWrite, type AuditEvent, type ExtensionRequest, type RecordQueue } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { BODY, nodeOf, ok, rig, type RigOptions } from '../testing/assistant-rig.js';
import { THREAD_CONTEXT_ACTION } from './thread-delivery.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';
import { THREAD_TEXT_INTRO } from './thread-text-context.js';

afterAll(removeAskFolders);

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const STORED = 'SENTINEL-STORED-ANSWER is listed.';
const UNPLACED = ok('{"route":"refuse","cause":"unplaced"}');
const immediate: RecordQueue = { enqueue: (job) => void job.write().catch(() => undefined) };
const settle = async (): Promise<void> => {
  for (let step = 0; step < 30; step += 1) await new Promise((resolve) => setImmediate(resolve));
};
const failure = (call: Promise<unknown>): Promise<unknown> => call.then(() => undefined, (thrown: unknown) => thrown);

const turn = (): AssistantThreadTurnWrite => ({
  id: crypto.randomUUID(),
  investigationId: INVESTIGATION,
  userId: PERSON,
  at: new Date('2026-11-18T10:00:00Z'),
  route: 'view',
  outcome: 'answered',
  questionHash: 'a'.repeat(64),
  entities: [],
  citationRefs: [],
  steps: 0,
  question: 'Who holds the item?',
  maskOn: false,
  sensitivityVersion: 'sv1:a',
  answer: { blocks: [{ kind: 'sentences', items: [{ form: 'frozen', text: STORED, cites: [] }] }] },
});

/** A turn through the real route whose loop is a stand-in that notes what it is given: the provider side of the turn. */
async function start(over: { readonly seed?: boolean; readonly env?: Record<string, string> } & Pick<RigOptions, 'sinkHolds' | 'sinkRejects'>) {
  const threads = createMemoryAssistantThreadStore();
  if (over.seed !== false) await threads.append(turn(), 0);
  const given: { context?: string | undefined }[] = [];
  const r = await rig({ reply: UNPLACED, threadStore: threads, records: immediate, settingsEnv: over.env ?? {}, loopStub: async (input) => (given.push({ context: input.context }), undefined), readNodes: () => [nodeOf('A-1', 'Live title')], ...(over.sinkHolds === undefined ? {} : { sinkHolds: over.sinkHolds }), ...(over.sinkRejects === undefined ? {} : { sinkRejects: over.sinkRejects }) });
  const call = r.route.handler(r.request({ ...BODY, investigationId: INVESTIGATION }, { principalId: PERSON, sensitivityVersion: () => 'sv1:a' }));
  const sent = (): string => JSON.stringify([given, r.fixture.calls]);
  const contextEvents = (): AuditEvent[] => r.events.filter((event) => event.action === THREAD_CONTEXT_ACTION);
  return { r, call, given, sent, contextEvents };
}

const isContext = (event: AuditEvent): boolean => event.action === THREAD_CONTEXT_ACTION;

describe('the stored text of the thread given to the loop, stored as a delivery first', () => {
  it('gives the provider none of the stored text while the acknowledgement of its event is held, then gives it once', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const t = await start({ sinkHolds: (event) => (isContext(event) ? held : undefined) });
    await settle();
    expect(t.given).toHaveLength(0);
    expect(t.sent()).not.toContain('SENTINEL-STORED-ANSWER');
    expect(t.contextEvents()).toHaveLength(0);
    release();
    await t.call;
    expect(t.given).toHaveLength(1);
    expect(t.given[0]?.context).toContain(THREAD_TEXT_INTRO);
    expect(t.given[0]?.context).toContain('SENTINEL-STORED-ANSWER');
    expect(t.contextEvents()).toHaveLength(1);
  });

  it('refuses the turn with AUDIT_UNAVAILABLE when the writer rejects the event, and the provider received nothing of the stored text', async () => {
    const t = await start({ sinkRejects: isContext });
    const error = await failure(t.call);
    expect(error).toBeInstanceOf(ExtensionRefusal);
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(t.given).toHaveLength(0);
    expect(t.sent()).not.toContain('SENTINEL-STORED-ANSWER');
    expect(t.r.fixture.calls.every((call) => !call.values.includes('SENTINEL-STORED-ANSWER'))).toBe(true);
    expect(t.contextEvents()).toHaveLength(0);
    expect(t.r.events.filter((event) => event.action === 'assistant.turn.closed' && event.result === 'failed')).toHaveLength(1);
  });

  it('writes no event when the thread has no text to send, or the operator turned the text off', async () => {
    const empty = await start({ seed: false });
    await empty.call;
    expect(empty.contextEvents()).toHaveLength(0);
    const off = await start({ env: { NEBURYX_ASSISTANT_CONTEXT_TEXT: 'false' } });
    await off.call;
    expect(off.contextEvents()).toHaveLength(0);
    expect(off.given[0]?.context).not.toContain(THREAD_TEXT_INTRO);
  });

  it('writes the event with no detail, the person, the source and the investigation, and never the text', async () => {
    const t = await start({});
    await t.call;
    const [event] = t.contextEvents();
    expect(t.contextEvents()).toHaveLength(1);
    expect(event).toMatchObject({ action: THREAD_CONTEXT_ACTION, result: 'success', actorId: PERSON, sourceId: 'demo', investigationId: INVESTIGATION });
    expect(event).not.toHaveProperty('detail');
    expect(JSON.stringify(event)).not.toContain('SENTINEL-STORED-ANSWER');
  });
});

describe('an earlier turn reaches the model only where a read of the thread would draw it', () => {
  const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'A-1' };
  const earlier = (over: Partial<AssistantThreadTurnWrite> = {}): AssistantThreadTurnWrite => ({ ...turn(), route: 'ask', intent: 'shared', entities: [{ role: 'id', ref }], citationRefs: [ref], steps: 1, policyVersion: 'investigator.g1.s0.m0', ...over });
  type Check = NonNullable<ExtensionRequest['checkStored']>;
  const checks = (result: 'checked' | 'unchecked' | 'unreachable' = 'checked', over: { readonly restricted?: boolean; readonly sourceChanged?: boolean } = {}): Check => async (_scope, copies) => ({ restricted: false, sourceChanged: false, ...over, copies: copies.map(() => result) });
  const refusing = (error: Error): Check => () => Promise.reject(error);
  /** What an earlier turn says of itself beside the person's question: its intent, the title of an element it ran over and cited, and its answer. */
  const OF_THE_TURN = ['ask "shared"', 'Live title', 'SENTINEL-STORED-ANSWER'];

  async function later(over: { readonly stored?: Partial<AssistantThreadTurnWrite>; readonly version?: string; readonly check?: Check; readonly env?: Record<string, string> } = {}) {
    const threads = createMemoryAssistantThreadStore();
    await threads.append(earlier(over.stored), 0);
    const given: string[] = [];
    const asked: unknown[] = [];
    const check = over.check ?? checks();
    const r = await rig({ reply: UNPLACED, threadStore: threads, records: immediate, settingsEnv: over.env ?? {}, loopStub: async (input) => (given.push(input.context ?? ''), undefined), readNodes: () => [nodeOf('A-1', 'Live title')] });
    const checkStored: Check = (scope, copies) => (asked.push(scope), check(scope, copies));
    const call = r.route.handler(r.request({ ...BODY, investigationId: INVESTIGATION }, { principalId: PERSON, sensitivityVersion: () => 'sv1:a', policyVersion: () => Promise.resolve(over.version ?? 'investigator.g2.s0.m0'), checkStored }));
    const router = (): string => r.fixture.calls[0]?.values ?? '';
    return { r, call, given, asked, router };
  }

  const nothingOfIt = (t: Awaited<ReturnType<typeof later>>): void => {
    for (const part of OF_THE_TURN) {
      expect(t.router()).not.toContain(part);
      expect(t.given[0]).not.toContain(part);
    }
  };

  it('gives the router and the loop a turn of the same access, though the grants counter has moved since', async () => {
    const t = await later();
    await t.call;
    for (const part of ['ask "shared"', 'Live title']) expect(t.router()).toContain(part);
    for (const part of OF_THE_TURN) expect(t.given[0]).toContain(part);
    expect(t.asked).toEqual([{ investigationId: INVESTIGATION, sourceId: 'demo', madeUnder: 'investigator.g2.s0.m0' }]);
  });

  it.each([
    ['was made under other access', {}, 'investigator.g2.s1.m0', checks()],
    ['records no access it was made under', { policyVersion: undefined }, undefined, checks()],
    ['was made on a source since re-pointed', {}, undefined, checks('unchecked', { sourceChanged: true })],
    ['holds an element that no longer reads', {}, undefined, checks('unchecked')],
    ['could not be checked because the source gave no answer', {}, undefined, checks('unreachable')],
    ['could not be checked at all', {}, undefined, refusing(new Error('the check failed'))],
  ] as const)('gives at most the question of a turn that %s, with the context text on, and the new turn goes on', async (_, stored, version, check) => {
    const t = await later({ stored, ...(version === undefined ? {} : { version }), check });
    await expect(t.call).resolves.toMatchObject({ status: 'answered' });
    nothingOfIt(t);
    expect(t.given[0]).toContain('Question: "Who holds the item?"');
  });

  it.each([
    ['was made under other access', 'investigator.g2.s1.m0', checks()],
    ['was made on a source since re-pointed', undefined, checks('unchecked', { sourceChanged: true })],
  ] as const)('gives nothing of a turn that %s when the context text is off', async (_, version, check) => {
    const t = await later({ env: { NEBURYX_ASSISTANT_CONTEXT_TEXT: 'false' }, ...(version === undefined ? {} : { version }), check });
    await t.call;
    nothingOfIt(t);
    expect(t.given[0]).not.toContain('Who holds the item?');
  });

  it('gives the loop no sentence of a turn that the read would not draw for a person a type is hidden from', async () => {
    const t = await later({ check: checks('checked', { restricted: true }) });
    await t.call;
    expect(t.given[0]).not.toContain('SENTINEL-STORED-ANSWER');
    // the turn itself was checked, so what it ran and cited is still given
    expect(t.router()).toContain('ask "shared"');
  });

  it.each([
    ['access changed', new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' }), 'CONFLICT'],
    ['the grant is gone', new ExtensionRefusal({ code: 'NOT_FOUND' }), 'NOT_FOUND'],
    ['its read could not be audited', new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' }), 'AUDIT_UNAVAILABLE'],
  ])('refuses the turn, with no model call, when the check of the earlier turns says %s', async (_, error, code) => {
    const t = await later({ check: refusing(error) });
    await expect(t.call).rejects.toMatchObject({ code });
    expect(t.r.fixture.calls).toEqual([]);
    expect(t.given).toEqual([]);
  });

  it('asks nothing of anyone with no sign-in, and gives a turn that records no access', async () => {
    const t = await later({ version: 'none', stored: { policyVersion: undefined } });
    await t.call;
    for (const part of OF_THE_TURN) expect(t.given[0]).toContain(part);
    expect(t.asked).toEqual([]);
  });
});
