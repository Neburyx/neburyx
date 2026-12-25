import { createHmac } from 'node:crypto';
import { ExtensionRefusal, assistantThreadListQuerySchema, type AssistantThreadTurnWrite, type AuditEvent, type AuditSink, type ChatInvestigation, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAssistantThreadListRoute } from './thread-list-route.js';
import { createAssistantThreadRoute } from './thread-route.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const QUESTION = 'Which widget is linked to the lamp?';
const TITLE = 'Lamp review';

const turn = (): AssistantThreadTurnWrite => ({ id: crypto.randomUUID(), investigationId: INVESTIGATION, userId: PERSON, at: new Date('2026-11-18T10:00:00Z'), route: 'ask', outcome: 'answered', questionHash: 'a'.repeat(64), entities: [], citationRefs: [], steps: 1, question: QUESTION, maskOn: false } as AssistantThreadTurnWrite);

interface Writer {
  readonly sink: AuditSink;
  readonly events: AuditEvent[];
  readonly release: () => void;
}

/** A writer that keeps each event it stores, can reject, and can hold every acknowledgement until `release`. */
function writer(mode: 'ok' | 'rejects' | 'held'): Writer {
  const events: AuditEvent[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sink: AuditSink = {
    record: async (event) => {
      if (mode === 'rejects') throw new Error('down');
      if (mode === 'held') await gate;
      events.push(event);
    },
  };
  return { sink, events, release };
}

const sign = (text: string): string => createHmac('sha256', 'a-test-key').update(text).digest('hex');
const named: ChatInvestigation = { id: INVESTIGATION, title: TITLE, caseRef: null, sourceId: 'demo', sourceAlias: 'demo', sourceState: 'available' };
const requestOf = (over: Partial<ExtensionRequest> = {}): ExtensionRequest =>
  ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 'tr-1', investigation: { id: INVESTIGATION, sourceId: 'demo' }, query: assistantThreadListQuerySchema.parse({}), sourceGranted: async () => true, policyVersion: () => Promise.resolve('none'), signText: sign, listVersion: () => Promise.resolve('access-1'), signal: new AbortController().signal, chatInvestigations: async () => [named], audit: { record: () => Promise.resolve() }, ...over }) as unknown as ExtensionRequest;

async function seeded() {
  const store = createMemoryAssistantThreadStore();
  await store.append(turn(), 0);
  return store;
}

const settled = async (promise: Promise<unknown>): Promise<'pending' | 'done'> => Promise.race([promise.then(() => 'done' as const, () => 'done' as const), new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 20))]);

const history = async (sink: () => AuditSink | undefined) => {
  const store = await seeded();
  return createAssistantThreadRoute({ threads: () => store, limit: () => 100, logger: () => undefined, durable: sink });
};
const listing = async (sink: () => AuditSink | undefined) => {
  const store = await seeded();
  return createAssistantThreadListRoute({ threads: () => store, logger: () => undefined, durable: sink });
};

const CASES = [
  { name: 'thread history', action: 'assistant.thread.read', run: async (sink: () => AuditSink | undefined) => (await history(sink)).handler(requestOf()), event: { sourceId: 'demo', investigationId: INVESTIGATION } },
  { name: 'thread list', action: 'assistant.thread.listed', run: async (sink: () => AuditSink | undefined) => (await listing(sink)).handler(requestOf()), event: {} },
] as const;

describe.each(CASES)('the $name delivery is audited before release', ({ action, run, event }) => {
  it('is refused with AUDIT_UNAVAILABLE and no stored text in the refusal when the writer rejects', async () => {
    const down = writer('rejects');
    const error = await run(() => down.sink).then(() => undefined, (failure: unknown) => failure);
    expect(error).toBeInstanceOf(ExtensionRefusal);
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(JSON.stringify(error)).not.toContain(QUESTION);
    expect(JSON.stringify(error)).not.toContain(TITLE);
    expect(down.events).toEqual([]);
  });

  it('is refused with AUDIT_UNAVAILABLE when no writer is attached', async () => {
    await expect(run(() => undefined)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it('is refused when the writer is gone at the moment of the call although it was there before', async () => {
    let attached: AuditSink | undefined = writer('ok').sink;
    await expect(run(() => attached)).resolves.toBeDefined();
    attached = undefined;
    await expect(run(() => attached)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it('releases nothing while the acknowledgement is held, and gives the content once it is let through', async () => {
    const held = writer('held');
    const pending = run(() => held.sink);
    expect(await settled(pending)).toBe('pending');
    held.release();
    expect(JSON.stringify(await pending)).toContain(action === 'assistant.thread.read' ? 'widget' : TITLE);
  });

  it(`stores one event ${action} with no detail, the caller, and the scope only where there is one`, async () => {
    const ok = writer('ok');
    await run(() => ok.sink);
    expect(ok.events).toEqual([{ actorId: PERSON, actorRole: 'investigator', action, result: 'success', traceId: 'tr-1', ...event }]);
  });
});

describe('the delivery events hold no stored text', () => {
  it('writes neither the question nor the title of a chat into either event', async () => {
    const ok = writer('ok');
    await (await history(() => ok.sink)).handler(requestOf());
    await (await listing(() => ok.sink)).handler(requestOf());
    expect(JSON.stringify(ok.events)).not.toContain(QUESTION);
    expect(JSON.stringify(ok.events)).not.toContain(TITLE);
    expect(ok.events.every((each) => each.detail === undefined)).toBe(true);
  });

  it('writes no event when the store cannot read, and ends in the fixed failure', async () => {
    const ok = writer('ok');
    const failing = createAssistantThreadRoute({ threads: () => createMemoryAssistantThreadStore({ failOn: 'read' }), limit: () => 100, logger: () => undefined, durable: () => ok.sink });
    await expect(failing.handler(requestOf())).rejects.toThrow('the thread of an investigation could not be read');
    expect(ok.events).toEqual([]);
  });
});
