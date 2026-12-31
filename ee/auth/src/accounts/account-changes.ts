import type { AccountChangesStore, AuditSink, RoleChange, RoleChanged } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from '../database.js';
import { revokeSessions } from '../sessions/store.js';
import { lockAdministrators } from './administrators.js';
import { accountsOfMode } from './listed-accounts.js';

interface Account {
  readonly role: string | null;
  readonly status: 'active' | 'disabled';
  readonly account_version: number;
}

class NotRecorded extends Error {}

const refused = (refusal: Extract<RoleChanged, { outcome: 'refused' }>['refusal']): RoleChanged => ({ outcome: 'refused', refusal });

function setRole(pool: pg.Pool, writer: AuditSink, change: RoleChange): Promise<RoleChanged> {
  return inTransaction(pool, async (client, transaction): Promise<RoleChanged> => {
    await lockAdministrators(client);
    const locked = new Map<string, Account>();
    for (const id of [...new Set([change.actorId, change.personId])].sort()) {
      const row = await client.query<Account>('SELECT role, status, account_version FROM users WHERE id = $1 FOR NO KEY UPDATE', [id]);
      if (row.rows[0] !== undefined) locked.set(id, row.rows[0]);
    }
    await change.confirm();
    const actor = locked.get(change.actorId);
    if (actor?.status !== 'active' || actor.role !== 'administrator') return refused('not-allowed');
    const listed = await client.query(`SELECT 1 FROM users u WHERE u.id = $3::uuid AND ${accountsOfMode(1, 2)}`, ['user_based', null, change.personId]);
    const person = locked.get(change.personId);
    if (person === undefined || listed.rowCount !== 1) return refused('unknown-person');
    if (person.status !== 'active') return refused('account-disabled');
    if (person.account_version !== change.expectedVersion) return refused('stale-version');
    if (person.role === change.role) return { outcome: 'unchanged', version: person.account_version };
    if (person.role === 'administrator') {
      const others = await client.query(
        `SELECT 1 FROM users u WHERE u.status = 'active' AND u.role = 'administrator' AND u.id <> $3::uuid AND ${accountsOfMode(1, 2)} LIMIT 1`,
        ['user_based', null, change.personId],
      );
      if (others.rowCount === 0) return refused('last-administrator');
    }
    const updated = await client.query<{ account_version: number }>('UPDATE users SET role = $2, updated_at = clock_timestamp() WHERE id = $1 RETURNING account_version', [change.personId, change.role]);
    await revokeSessions(client, change.personId, new Date());
    try {
      await writer.record(
        { actorId: change.actorId, actorRole: 'administrator', traceId: change.traceId, action: 'user.role.changed', result: 'success', resourceType: 'user', resourceRef: change.personId, detail: { roleChange: { from: person.role as RoleChange['role'] | null, to: change.role } } },
        { transaction },
      );
    } catch (error) {
      throw new NotRecorded('the role change could not be recorded', { cause: error });
    }
    return { outcome: 'saved', version: (updated.rows[0] as { account_version: number }).account_version };
  }).catch((error: unknown): RoleChanged => {
    if (error instanceof NotRecorded) return refused('not-recorded');
    throw error;
  });
}

export function createAccountChanges({ pool, writer }: { readonly pool: pg.Pool; readonly writer: AuditSink }): AccountChangesStore {
  return { setRole: (change) => setRole(pool, writer, change) };
}
