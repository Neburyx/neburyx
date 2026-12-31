import type { FastifyBaseLogger } from 'fastify';
import type { ThreadRetention } from '@neburyx/contracts';
import type { ThreadRemovalStore } from '../db/thread-removal-repository.js';
import type { SettingsStore } from '../db/settings-repository.js';
import type { AuditSink } from '../seams/seams.js';
import { shownThreadRetention } from '../settings/thread-retention.js';
import type { Task } from './tasks.js';

export interface ThreadRemovalDeps {
  readonly store: ThreadRemovalStore & Pick<SettingsStore, 'readSavedThreadRetention'>;
  /** The rule of the variable when the deployment sets it. */
  readonly pinned: ThreadRetention | undefined;
  readonly audit: AuditSink;
  readonly logger: FastifyBaseLogger;
  /** When the process started, in the milliseconds of `now`. */
  readonly startedAt: number;
  readonly now: () => number;
}

const TASK = 'remove-kept-assistant-chats';
/** Every day at 03:53, apart from the other daily removals. */
const SCHEDULE = '53 3 * * *';
/** A rule lost in an edit of the configuration is noticed and put back within this time before anything kept is deleted. */
export const REMOVAL_DELAY_MS = 60 * 60 * 1000;
const BATCH = 50;

/** Says at start, once, that chats are kept although the rule now clears, so that a deployment that lost its setting can put it back before the daily run. It removes nothing. */
export async function warnOfKeptChats({ store, pinned, logger }: Pick<ThreadRemovalDeps, 'store' | 'pinned' | 'logger'>): Promise<void> {
  try {
    if ((await shownThreadRetention({ pinned, store })) !== 'clear' || !(await store.keptChatsExist())) return;
    logger.warn({ event: 'assistant.kept_chats_to_be_removed' }, 'the rule for assistant chats is to clear them at a close; chats kept for closed and archived investigations are deleted by the first daily run that comes an hour or more after a start');
  } catch {
    logger.warn({ event: 'assistant.kept_chats_unchecked' }, 'whether chats are kept for closed investigations could not be checked');
  }
}

/** Removes the chats kept for closed and archived investigations while the rule clears. Safe to run twice and at the same moment: each batch holds the rule's lock. */
export async function removeKeptChats({ store, pinned, audit, logger, startedAt, now }: ThreadRemovalDeps): Promise<number> {
  if (now() - startedAt < REMOVAL_DELAY_MS) return 0;
  let total = 0;
  for (;;) {
    const removed = await store.removeKeptChats({
      pinned,
      batch: BATCH,
      beforeCommit: (origin, transaction) => audit.record({ actorId: 'system', actorRole: 'system', action: 'assistant.thread.removed', traceId: 'purge', result: 'success', detail: { threadRemoval: { rule: 'clear', origin } } }, { transaction }),
    });
    total += removed;
    if (removed === 0) break;
  }
  if (total > 0) logger.info({ event: 'assistant.kept_chats_removed' }, 'chats kept for closed and archived investigations removed');
  return total;
}

export function threadRemovalTask(deps: ThreadRemovalDeps): Task {
  return { name: TASK, schedule: SCHEDULE, queue: TASK, jobKey: TASK, run: async () => void (await removeKeptChats(deps)) };
}
