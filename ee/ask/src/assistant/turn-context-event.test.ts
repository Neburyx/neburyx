import { ExtensionRefusal, type AssistantThreadTurnWrite, type AuditEvent, type RecordQueue } from '@neburyx/contracts';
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
