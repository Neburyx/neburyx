import type pg from 'pg';
import { THREAD_RETENTION_KEY, auditTransaction, commitTransaction, type AuditTransaction, type ThreadRetention } from '@neburyx/contracts';
import { createSettingsStore } from './settings-repository.js';

/** Where the rule that clears came from. */
type ThreadRuleOrigin = 'console' | 'variable' | 'default';

interface KeptChatRemoval {
  readonly pinned: ThreadRetention | undefined;
  /** How many investigations one transaction takes. */
  readonly batch: number;
  /** Runs in the transaction of a batch that removed something; a rejection keeps what it would have removed. */
  readonly beforeCommit: (origin: ThreadRuleOrigin, transaction: AuditTransaction) => Promise<void>;
}

export interface ThreadRemovalStore {
  /** Whether chats kept at a close or an archive are still stored for investigations that are closed or archived. False where the database has no kept chats at all. */
  keptChatsExist(): Promise<boolean>;
  /** One batch, under the exclusive lock of the rule and with the rule read under it: how many investigations lost something. It rejects on a saved rule that cannot be read. */
  removeKeptChats(removal: KeptChatRemoval): Promise<number>;
}

export interface AssistantChatPresence {
  /** Whether this database holds the assistant's chats at all. */
  hasAssistantChats(): Promise<boolean>;
}

const HAS_REMOVAL = "SELECT to_regprocedure('assistant_remove_kept_chats(integer)') IS NOT NULL AS present";
/** The largest batch the function's parameter takes. */
const EVERY_ONE = 2_147_483_647;

const hasKeptChats = async (pool: pg.Pool): Promise<boolean> => (await pool.query<{ present: boolean }>(HAS_REMOVAL)).rows[0]?.present === true;

/** The removal on the transaction of the save that makes the rule clear, which holds the rule's exclusive lock. Every investigation that waits is taken at once: nothing is saved unless all of it goes. */
export async function removeKeptChatsOn(transaction: AuditTransaction): Promise<number> {
  const found = (await transaction.query(HAS_REMOVAL, [])) as { rows: { present: boolean }[] };
  if (found.rows[0]?.present !== true) return 0;
  const result = (await transaction.query('SELECT assistant_remove_kept_chats($1) AS removed', [EVERY_ONE])) as { rows: { removed: number }[] };
  return result.rows[0]?.removed ?? 0;
}

export function createThreadRemovalStore(pool: pg.Pool): ThreadRemovalStore & AssistantChatPresence {
  const settings = createSettingsStore(pool);
  return {
    async keptChatsExist() {
      if (!(await hasKeptChats(pool))) return false;
      return (await pool.query<{ waiting: boolean }>('SELECT EXISTS (SELECT assistant_waiting_kept_chats()) AS waiting')).rows[0]?.waiting === true;
    },
    hasAssistantChats: () => hasKeptChats(pool),
    async removeKeptChats({ pinned, batch, beforeCommit }) {
      if (!(await hasKeptChats(pool))) return 0;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { transaction, committed } = auditTransaction((text, values) => client.query(text, values === undefined ? undefined : [...values]));
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [THREAD_RETENTION_KEY]);
        const saved = pinned === undefined ? await settings.readSavedThreadRetention(transaction) : undefined;
        let removed = 0;
        if ((pinned ?? saved?.rule ?? 'clear') === 'clear') {
          removed = (await client.query<{ removed: number }>('SELECT assistant_remove_kept_chats($1) AS removed', [batch])).rows[0]?.removed ?? 0;
          if (removed > 0) await beforeCommit(pinned !== undefined ? 'variable' : saved !== undefined ? 'console' : 'default', transaction);
        }
        await commitTransaction(client);
        committed('COMMIT');
        return removed;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
