import type { AuditTransaction, ThreadRetention } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { SettingsStore } from '../db/settings-repository.js';
import { AppError } from '../errors.js';

/** The code the log line carries when the rule cannot be read: the driver's own text is never logged. */
const FAILURE_CODE = 'RETENTION_SETTING_UNREADABLE';

/** The function of the extension's migrations that the trigger on investigations runs; without it there are no chats to keep. */
const HAS_CHATS = "SELECT to_regprocedure('assistant_clear_threads()') IS NOT NULL AS present";

/** Read by that function, and only for the investigation whose id it holds, for this transaction. */
const KEEP = "SELECT set_config('neburyx.keep_assistant_threads', $1, true)";

export interface ThreadRetentionDeps {
  /** The rule of the variable when the deployment sets it; then no saved value is read. */
  readonly pinned: ThreadRetention | undefined;
  readonly store: Pick<SettingsStore, 'readSavedThreadRetention'>;
  readonly logger: Pick<FastifyBaseLogger, 'error'>;
}

export interface ChatsAtClose {
  /** Called on the transaction that closes or archives an investigation, before it does: says whether the chats stay. Every path that does not call it clears them. */
  apply(investigationId: string, on: AuditTransaction): Promise<void>;
}

/** A rule that cannot be read is never replaced by another: the investigation is not closed, because clearing cannot be undone. */
export function chatsAtClose({ pinned, store, logger }: ThreadRetentionDeps): ChatsAtClose {
  return {
    async apply(investigationId, on) {
      try {
        const found = (await on.query(HAS_CHATS, [])) as { rows: { present: boolean }[] };
        if (found.rows[0]?.present !== true) return;
        const rule = pinned ?? (await store.readSavedThreadRetention(on))?.rule ?? 'clear';
        if (rule === 'keep') await on.query(KEEP, [investigationId]);
      } catch {
        logger.error({ event: 'settings.retention_unreadable', code: FAILURE_CODE, setting: 'retention.assistant_threads' }, 'the chat retention could not be read, so the change is refused');
        throw new AppError('RETENTION_UNAVAILABLE');
      }
    },
  };
}
