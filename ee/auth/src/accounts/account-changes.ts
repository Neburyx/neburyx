import { recordsGroups, type AccountChangesStore, type AuditEvent, type AuditSink, type AuditTransaction, type OwnerTransfer, type OwnerTransferred, type RoleChange, type RoleChanged, type StatusChange, type StatusChanged } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from '../database.js';
import { revokeSessions } from '../sessions/store.js';
import { enableBlock, endOnDisable, revokeIssuedInvites, revokeIssuedRecoveryLinks } from './account-service.js';
import { lockAdministrators } from './administrators.js';
import { accountsOfMode } from './listed-accounts.js';
import { lockSignInName } from './sign-in-name.js';

interface Account {
  readonly id: string;
  readonly issuer: string;
  readonly login_name: string | null;
  readonly role: string | null;
  readonly status: 'active' | 'disabled';
  readonly account_version: number;
}

class NotRecorded extends Error {}

type Common = 'not-allowed' | 'unknown-person' | 'stale-version';

/**
 * Holds the administrators' lock and the rows of the caller and of the person, then looks at the caller again and at the person as they are
 * now. Gives the person, or why nothing may be done to them.
 */
async function held(client: pg.PoolClient, change: RoleChange | StatusChange): Promise<Account | Common> {
  const locked = await lockedByAdministrator(client, change, [change.personId]);
  if (locked === 'not-allowed') return locked;
  const person = locked.get(change.personId);
  if (person === undefined || !(await isListed(client, change.personId))) return 'unknown-person';
  return person.account_version === change.expectedVersion ? person : 'stale-version';
}

/** The administrators' lock and then the rows of the caller and of `people`, in ID order; the caller is looked at again once their row is held. */
async function lockedByAdministrator(client: pg.PoolClient, change: Pick<RoleChange, 'actorId' | 'confirm'>, people: readonly string[]): Promise<ReadonlyMap<string, Account> | 'not-allowed'> {
  await lockAdministrators(client);
  const locked = new Map<string, Account>();
  for (const id of [...new Set([change.actorId, ...people])].sort()) {
    const row = await client.query<Account>('SELECT id, issuer, login_name, role, status, account_version FROM users WHERE id = $1 FOR NO KEY UPDATE', [id]);
    if (row.rows[0] !== undefined) locked.set(id, row.rows[0]);
  }
  await change.confirm();
  const actor = locked.get(change.actorId);
  return actor?.status === 'active' && actor.role === 'administrator' ? locked : 'not-allowed';
}

const isListed = async (client: pg.PoolClient, personId: string): Promise<boolean> =>
  (await client.query(`SELECT 1 FROM users u WHERE u.id = $3::uuid AND ${accountsOfMode(1, 2)}`, ['user_based', null, personId])).rowCount === 1;

const anotherAdministrator = async (client: pg.PoolClient, personId: string): Promise<boolean> =>
  (await client.query(`SELECT 1 FROM users u WHERE u.status = 'active' AND u.role = 'administrator' AND u.id <> $3::uuid AND ${accountsOfMode(1, 2)} LIMIT 1`, ['user_based', null, personId])).rowCount !== 0;

/** An event of the change, stored in its transaction; where it cannot be, nothing is changed. */
async function record(writer: AuditSink, transaction: AuditTransaction, change: RoleChange | StatusChange, event: Pick<Parameters<AuditSink['record']>[0], 'action' | 'resourceType' | 'resourceRef' | 'detail'>): Promise<void> {
  try {
    await writer.record({ actorId: change.actorId, actorRole: 'administrator', traceId: change.traceId, result: 'success', ...event }, { transaction });
  } catch (error) {
    throw new NotRecorded('the change could not be recorded', { cause: error });
  }
}

async function recordRevoked(writer: AuditSink, transaction: AuditTransaction, change: RoleChange | StatusChange, invites: readonly string[]): Promise<void> {
  for (const id of invites) await record(writer, transaction, change, { action: 'user.invite.revoke', resourceType: 'user_invite', resourceRef: id });
}

async function recordLinksRevoked(writer: AuditSink, transaction: AuditTransaction, change: RoleChange | StatusChange, links: readonly string[]): Promise<void> {
  for (const id of links) await record(writer, transaction, change, { action: 'user.recovery_link.revoke', resourceType: 'user_invite', resourceRef: id });
}

/** One change of one account in one transaction, which a failed audit event undoes. */
function changing<Answer>(pool: pg.Pool, notRecorded: Answer, work: (client: pg.PoolClient, transaction: AuditTransaction) => Promise<Answer>): Promise<Answer> {
  return inTransaction(pool, work).catch((error: unknown): Answer => {
    if (error instanceof NotRecorded) return notRecorded;
    throw error;
  });
}

const version = async (client: pg.PoolClient, text: string, values: readonly unknown[]): Promise<number> => ((await client.query<{ account_version: number }>(text, [...values])).rows[0] as { account_version: number }).account_version;

function setRole(pool: pg.Pool, writer: AuditSink, change: RoleChange): Promise<RoleChanged> {
  const refused = (refusal: Extract<RoleChanged, { outcome: 'refused' }>['refusal']): RoleChanged => ({ outcome: 'refused', refusal });
  return changing(pool, refused('not-recorded'), async (client, transaction) => {
    const person = await held(client, change);
    if (typeof person === 'string') return refused(person);
    if (person.status !== 'active') return refused('account-disabled');
    if (person.role === change.role) return { outcome: 'unchanged', version: person.account_version };
    if (person.role === 'administrator' && !(await anotherAdministrator(client, change.personId))) return refused('last-administrator');
    const updated = await version(client, 'UPDATE users SET role = $2, updated_at = clock_timestamp() WHERE id = $1 RETURNING account_version', [change.personId, change.role]);
    await revokeSessions(client, change.personId, new Date());
    // the role changes here, so an account that was an Administrator is one no longer
    const issued = person.role === 'administrator' ? await revokeIssuedInvites(client, change.personId) : [];
    const links = person.role === 'administrator' ? await revokeIssuedRecoveryLinks(client, change.personId) : [];
    await record(writer, transaction, change, { action: 'user.role.changed', resourceType: 'user', resourceRef: change.personId, detail: { roleChange: { from: person.role as RoleChange['role'] | null, to: change.role } } });
    await recordRevoked(writer, transaction, change, issued);
    await recordLinksRevoked(writer, transaction, change, links);
    return { outcome: 'saved', version: updated };
  });
}

/** Disables or enables one account, ending on a disable all that the host command ends. */
async function setStatus(pool: pg.Pool, writer: AuditSink, change: StatusChange): Promise<StatusChanged> {
  const refused = (refusal: Extract<StatusChanged, { outcome: 'refused' }>['refusal']): StatusChanged => ({ outcome: 'refused', refusal });
  // the name is locked before anything is read; an account's name never changes
  const name = (await pool.query<{ login_name: string | null }>('SELECT login_name FROM users WHERE id = $1', [change.personId])).rows[0]?.login_name;
  return changing(pool, refused('not-recorded'), async (client, transaction) => {
    if (name !== undefined && name !== null) await lockSignInName(client, name);
    const person = await held(client, change);
    if (typeof person === 'string') return refused(person);
    if (person.status === change.status) return { outcome: 'unchanged', version: person.account_version };
    if (change.status === 'disabled') {
      if (person.role === 'administrator' && !(await anotherAdministrator(client, change.personId))) return refused('last-administrator');
    } else {
      const blocked = await enableBlock(client, person);
      if (blocked !== undefined) return refused(blocked === 'name-taken' ? 'sign-in-name-in-use' : 'invite-open');
    }
    const updated = await version(client, 'UPDATE users SET status = $2, updated_at = clock_timestamp() WHERE id = $1 RETURNING account_version', [change.personId, change.status]);
    const ended = change.status === 'disabled' ? await endOnDisable(client, person) : undefined;
    const of = { resourceType: 'user', resourceRef: change.personId };
    await record(writer, transaction, change, change.status === 'disabled' ? { ...of, action: 'user.disable' } : { ...of, action: 'user.enable' });
    if (ended !== undefined) {
      await recordRevoked(writer, transaction, change, [...ended.issued, ...(ended.ofName === undefined ? [] : [ended.ofName])]);
      await recordLinksRevoked(writer, transaction, change, ended.links);
    }
    return { outcome: 'saved', version: updated };
  });
}

/**
 * Moves what a disabled account owns to an account that can hold it. One event names the two accounts and one each investigation; a
 * transfer whose events cannot all be stored moves nothing.
 */
function transferInvestigations(pool: pg.Pool, writer: AuditSink, change: OwnerTransfer): Promise<OwnerTransferred> {
  const refused = (refusal: Extract<OwnerTransferred, { outcome: 'refused' }>['refusal']): OwnerTransferred => ({ outcome: 'refused', refusal });
  if (!recordsGroups(writer)) return Promise.resolve(refused('not-recorded'));
  return changing(pool, refused('not-recorded'), async (client, transaction) => {
    const locked = await lockedByAdministrator(client, change, [change.personId, change.toUserId]);
    if (locked === 'not-allowed') return refused(locked);
    const source = locked.get(change.personId);
    if (source === undefined || !(await isListed(client, change.personId))) return refused('unknown-person');
    if (source.status !== 'disabled') return refused('account-active');
    if (source.account_version !== change.expectedVersion) return refused('stale-version');
    const recipient = locked.get(change.toUserId);
    const eligible = recipient !== undefined && recipient.id !== source.id && recipient.status === 'active' && (recipient.role === 'administrator' || recipient.role === 'investigator') && (await isListed(client, recipient.id));
    if (!eligible) return refused('recipient-not-eligible');
    const moved = await change.move(transaction);
    const updated = await version(client, 'UPDATE users SET account_version = account_version + 1, updated_at = clock_timestamp() WHERE id = $1 RETURNING account_version', [source.id]);
    const of = { actorId: change.actorId, actorRole: 'administrator', traceId: change.traceId, result: 'success', detail: { ownerTransfer: { from: source.id, to: recipient.id } } } as const;
    const events: AuditEvent[] = [
      { ...of, action: 'user.investigations.transfer', resourceType: 'user', resourceRef: source.id },
      ...moved.map((investigation) => ({ ...of, action: 'investigation.transfer', investigationId: investigation.id, sourceId: investigation.sourceId })),
    ];
    try {
      await writer.recordAll(events, { transaction });
    } catch (error) {
      throw new NotRecorded('the transfer could not be recorded', { cause: error });
    }
    return { outcome: 'saved', version: updated };
  });
}

export function createAccountChanges({ pool, writer }: { readonly pool: pg.Pool; readonly writer: AuditSink }): AccountChangesStore {
  return { setRole: (change) => setRole(pool, writer, change), setStatus: (change) => setStatus(pool, writer, change), transferInvestigations: (change) => transferInvestigations(pool, writer, change) };
}
