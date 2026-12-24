import { assistantChatLookupResponseSchema, assistantThreadClearResponseSchema, type AssistantThreadTurnWrite, type AuditEvent, type AuditSink, type ChatInvestigation, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { THREAD_CLEAR_FIELDS, THREAD_LOOKUP_FIELDS } from './thread-classification.js';
import { createAssistantThreadClearRoute } from './thread-clear-route.js';
import { createAssistantThreadLookupRoute } from './thread-lookup-route.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const OTHER_INVESTIGATION = '0192f000-0000-7000-8000-0000000000a2';
const QUESTION = 'Which widget is linked to the lamp?';
const TITLE = 'Lamp review';

const turn = (investigationId: string): AssistantThreadTurnWrite => ({ id: crypto.randomUUID(), investigationId, userId: PERSON, at: new Date('2026-11-18T10:00:00Z'), route: 'ask', outcome: 'answered', questionHash: 'a'.repeat(64), entities: [], citationRefs: [], steps: 1, question: QUESTION, maskOn: false } as AssistantThreadTurnWrite);
const named = (id: string): ChatInvestigation => ({ id, title: TITLE, caseRef: null, sourceId: 'demo', sourceAlias: 'demo', sourceState: 'available' });

/** The queued path with the audit store down: every event it is handed is lost. */
const lostQueue = (lost: AuditEvent[]): AuditSink => ({
  record: (event) => {
    lost.push(event);
    return Promise.reject(new Error('down'));
  },
});

const requestOf = (over: Partial<ExtensionRequest> = {}): ExtensionRequest =>
  ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 'tr-1', investigation: { id: INVESTIGATION, sourceId: 'demo' }, sourceGranted: async () => true, body: { investigationIds: [INVESTIGATION, OTHER_INVESTIGATION] }, signal: new AbortController().signal, chatInvestigations: async (ids: readonly string[]) => ids.map(named), audit: lostQueue([]), ...over }) as unknown as ExtensionRequest;

describe('the classification of the bookkeeping routes of the thread', () => {
  it('lists exactly the fields the answer schemas hold, so a field added to an answer fails here until it is classified', () => {
    expect(Object.keys(assistantChatLookupResponseSchema.shape)).toEqual([...THREAD_LOOKUP_FIELDS]);
    expect(Object.keys(assistantThreadClearResponseSchema.shape)).toEqual([...THREAD_CLEAR_FIELDS]);
  });

  it('answers the lookup with only the classified fields, ids the caller named, and no text, while the audit store is down and no durable writer is attached', async () => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn(INVESTIGATION), 0);
    const lost: AuditEvent[] = [];
    const answer = assistantChatLookupResponseSchema.parse(await createAssistantThreadLookupRoute({ threads: () => store, logger: () => undefined }).handler(requestOf({ audit: lostQueue(lost) })));
    expect(Object.keys(answer)).toEqual([...THREAD_LOOKUP_FIELDS]);
    expect(answer).toEqual({ withChat: [INVESTIGATION] });
    expect(JSON.stringify(answer)).not.toContain(QUESTION);
    expect(JSON.stringify(answer)).not.toContain(TITLE);
    expect(lost).toEqual([]);
  });

  it('answers a lookup of ids none of which the caller may open with an empty list, never an id that was not named', async () => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn(OTHER_INVESTIGATION), 0);
    const answer = assistantChatLookupResponseSchema.parse(await createAssistantThreadLookupRoute({ threads: () => store, logger: () => undefined }).handler(requestOf({ chatInvestigations: async () => [named(INVESTIGATION)] })));
    expect(answer).toEqual({ withChat: [] });
  });

  it('clears with only the classified field while its queued event is lost, and the clear does not depend on the audit store', async () => {
    const store = createMemoryAssistantThreadStore();
    await store.append(turn(INVESTIGATION), 0);
    const lost: AuditEvent[] = [];
    const answer = assistantThreadClearResponseSchema.parse(await createAssistantThreadClearRoute({ threads: () => store, logger: () => undefined }).handler(requestOf({ audit: lostQueue(lost) })));
    expect(Object.keys(answer)).toEqual([...THREAD_CLEAR_FIELDS]);
    expect(answer).toEqual({ cleared: true });
    expect((await store.read(INVESTIGATION, PERSON, 100)).turns).toHaveLength(0);
    expect(lost.map((event) => event.action)).toEqual(['assistant.thread.cleared']);
    expect(lost[0]?.detail).toEqual({ threadClear: { cleared: true } });
  });
});
