import { describe, expect, it, vi } from 'vitest';
import { auditDetailSchema, type AuditEvent } from '@neburyx/contracts';
import { createLogger } from '../logger.js';
import { MEMORY_TRANSACTION } from '../testing/memory-transaction.js';
import { REMOVAL_DELAY_MS, removeKeptChats, warnOfKeptChats, type ThreadRemovalDeps } from './thread-removal.js';

function depsWith(over: Partial<ThreadRemovalDeps['store']> = {}, audited: AuditEvent[] = [], lines: string[] = []): ThreadRemovalDeps {
  let left = 2;
  return {
    store: {
      readSavedThreadRetention: () => Promise.resolve(undefined),
      keptChatsExist: () => Promise.resolve(true),
      removeKeptChats: async ({ beforeCommit }) => {
        if (left === 0) return 0;
        left -= 1;
        await beforeCommit('console', MEMORY_TRANSACTION);
        return 3;
      },
      ...over,
    },
    pinned: undefined,
    audit: { record: (event) => { audited.push(event); return Promise.resolve(); } },
    logger: createLogger({ write: (line: string) => void lines.push(line) }),
    startedAt: 0,
    now: () => REMOVAL_DELAY_MS,
  };
}

describe('the removal of kept chats', () => {
  it('records one event for each batch that removed something, with the rule and its origin and no count or investigation, and stops at a batch that removed nothing', async () => {
    const audited: AuditEvent[] = [];
    expect(await removeKeptChats(depsWith({}, audited))).toBe(6);
    const event = { actorId: 'system', actorRole: 'system', action: 'assistant.thread.removed', traceId: 'purge', result: 'success', detail: { threadRemoval: { rule: 'clear', origin: 'console' } } };
    expect(audited).toEqual([event, event]);
    expect(auditDetailSchema.safeParse(audited[0]?.detail).success).toBe(true);
  });

  it('removes nothing within an hour of the start', async () => {
    const remove = vi.fn(() => Promise.resolve(1));
    expect(await removeKeptChats({ ...depsWith({ removeKeptChats: remove }), now: () => REMOVAL_DELAY_MS - 1 })).toBe(0);
    expect(remove).not.toHaveBeenCalled();
  });

  it('raises when the event is refused, so the runner retries the task', async () => {
    await expect(removeKeptChats({ ...depsWith(), audit: { record: () => Promise.reject(new Error('the sink is down')) } })).rejects.toThrow('the sink is down');
  });
});

describe('what the start says about kept chats', () => {
  const said = async (over: Partial<ThreadRemovalDeps['store']>, pinned?: 'clear' | 'keep') => {
    const lines: string[] = [];
    await warnOfKeptChats({ ...depsWith(over, [], lines), pinned });
    return lines.map((line) => (JSON.parse(line) as { event: string }).event);
  };

  it('says once that they will be removed, when the rule clears and some are kept', async () => {
    expect(await said({})).toEqual(['assistant.kept_chats_to_be_removed']);
  });

  it('says nothing under keep, with none kept or with a saved rule that cannot be read', async () => {
    expect(await said({}, 'keep')).toEqual([]);
    expect(await said({ keptChatsExist: () => Promise.resolve(false) })).toEqual([]);
    expect(await said({ readSavedThreadRetention: () => Promise.reject(new Error('unreadable')) })).toEqual([]);
  });

  it('starts anyway when the database does not answer, and says so', async () => {
    expect(await said({ keptChatsExist: () => Promise.reject(new Error('down')) })).toEqual(['assistant.kept_chats_unchecked']);
  });
});
