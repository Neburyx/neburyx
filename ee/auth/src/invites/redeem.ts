import { createHash } from 'node:crypto';
import { ExtensionRefusal, SYSTEM_ACTOR_ID, type AuditSink, type OpenedInvite, type RedeemLinkRequest } from '@neburyx/contracts';
import type pg from 'pg';
import { lockSignInName } from '../accounts/sign-in-name.js';
import { base32, keyUri } from '../authenticator/key-uri.js';
import { openSecret, sealSecret, type SecretContext } from '../authenticator/secret-box.js';
import { matchTotpStep, newTotpSecret } from '../authenticator/totp.js';
import { inTransaction } from '../database.js';
import type { HashingQueue } from '../password/hashing-queue.js';
import { hashPassword } from '../password/password-hash.js';
import { passwordProblem } from '../password/password-rule.js';

const BUSY_RETRY_MS = 1000;
/** Matches only an invite that can still be used, judged by the database's clock at the moment it is asked. */
const LIVE = "token_hash = $1 AND purpose = 'invite' AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()";

export interface Redemption {
  readonly pool: pg.Pool;
  readonly writer: AuditSink;
  readonly newId: () => string;
  readonly totpKey: Buffer;
  readonly organization: string | undefined;
  readonly common: ReadonlySet<string>;
  readonly hashing: HashingQueue;
}

export interface Caller {
  /** The pre-session value the request proved. */
  readonly preSession: string;
  /** Asked again after every wait, as the value may have lapsed meanwhile. */
  readonly stillValid: () => boolean;
  readonly traceId: string;
  /** Aborted when the caller has gone: a call still waiting is then not hashed. */
  readonly signal?: AbortSignal;
}

interface LiveInvite {
  readonly id: string;
  readonly login_name: string;
  readonly display_name: string;
  readonly email: string | null;
  readonly role: OpenedInvite['role'];
  readonly created_by: string;
  readonly expires_at: Date;
}

const deadLink = (): ExtensionRefusal => new ExtensionRefusal({ code: 'NOT_FOUND' });
const invalid = (reason: string): ExtensionRefusal => new ExtensionRefusal({ code: 'INVALID_REQUEST', reason });

const hashOf = (token: string): Buffer => createHash('sha256').update(token).digest();

async function liveInvite(database: pg.Pool | pg.PoolClient, token: string): Promise<LiveInvite> {
  const found = await database.query<LiveInvite>(`SELECT id, login_name, display_name, email, role, created_by, expires_at FROM user_invites WHERE ${LIVE}`, [hashOf(token)]);
  const invite = found.rows[0];
  if (invite === undefined) throw deadLink();
  return invite;
}

/** A ticket opens only for the invite and the browser it was made for. */
const enrolment = (inviteId: string, preSession: string): SecretContext => ({ use: 'enrolment', bound: [inviteId, preSession] });

export async function openInvite({ pool, totpKey, organization }: Redemption, token: string, caller: Caller): Promise<OpenedInvite> {
  const invite = await liveInvite(pool, token);
  let issuer: OpenedInvite['issuer'];
  if (invite.created_by !== SYSTEM_ACTOR_ID) {
    const found = await pool.query<{ display_name: string; role: OpenedInvite['role'] | null }>('SELECT display_name, role FROM users WHERE id = $1', [invite.created_by]);
    const [person] = found.rows;
    if (person !== undefined && person.role !== null && person.display_name !== '') issuer = { name: person.display_name, role: person.role };
  }
  const secret = newTotpSecret();
  const key = base32(secret);
  return {
    purpose: 'invite',
    role: invite.role,
    expiresAt: invite.expires_at.toISOString(),
    ...(issuer === undefined ? {} : { issuer }),
    authenticator: { key, uri: keyUri(key, invite.login_name, organization) },
    ticket: sealSecret(totpKey, secret, enrolment(invite.id, caller.preSession)).toString('base64url'),
  };
}

type Finish = Extract<RedeemLinkRequest, { readonly password: string; readonly ticket: string }>;

/** Makes the account of a live invite, or nothing: every check that can refuse comes before the password is hashed. */
export async function acceptInvite(redemption: Redemption, { token, password, code, ticket }: Finish, caller: Caller): Promise<void> {
  const { pool, totpKey, common, hashing } = redemption;
  const invite = await liveInvite(pool, token);
  const secret = openSecret(totpKey, Buffer.from(ticket, 'base64url'), enrolment(invite.id, caller.preSession));
  if (secret === undefined) throw invalid('enrolment-expired');
  const problem = passwordProblem(password, common);
  if (problem !== undefined) throw invalid(problem);
  // judged as the request arrives, so a wait for hashing does not lapse the code
  const step = matchTotpStep(secret, code, new Date());
  if (step === undefined) throw invalid('code-not-correct');
  const hashed = await hashing.run(async () => {
    // the link may have been used or revoked while this waited for its place
    await liveInvite(pool, token);
    if (!caller.stillValid()) throw invalid('enrolment-expired');
    return hashPassword(password);
  }, caller.signal);
  if (!hashed.ok) throw new ExtensionRefusal({ code: 'RATE_LIMITED', reason: 'busy', retryAfterMs: BUSY_RETRY_MS });
  await createAccount(redemption, { invite, token, passwordHash: hashed.value, secret, step }, caller);
}

interface Proven {
  readonly invite: LiveInvite;
  readonly token: string;
  readonly passwordHash: string;
  readonly secret: Buffer;
  readonly step: number;
}

function createAccount({ pool, writer, newId, totpKey }: Redemption, { invite, token, passwordHash, secret, step }: Proven, caller: Caller): Promise<void> {
  return inTransaction(pool, async (client, transaction) => {
    await lockSignInName(client, invite.login_name);
    // of two that finish one link, one claims it
    const claimed = await client.query(`UPDATE user_invites SET used_at = clock_timestamp() WHERE ${LIVE}`, [hashOf(token)]);
    if (claimed.rowCount !== 1) throw deadLink();
    if (!caller.stillValid()) throw invalid('enrolment-expired');
    const taken = await client.query("SELECT 1 FROM users WHERE issuer = 'local' AND login_name = $1 AND status = 'active'", [invite.login_name]);
    if (taken.rowCount !== 0) throw deadLink();
    const userId = newId();
    await client.query("INSERT INTO users (id, issuer, subject, login_name, display_name, email, role) VALUES ($1, 'local', $2, $3, $4, $5, $6)", [userId, userId, invite.login_name, invite.display_name, invite.email, invite.role]);
    await client.query(
      `INSERT INTO local_credentials (user_id, password_hash, totp_secret, totp_enrolled_at, totp_last_step, password_changed_at)
       VALUES ($1, $2, $3, statement_timestamp(), $4, statement_timestamp())`,
      [userId, passwordHash, sealSecret(totpKey, secret, { use: 'credential', bound: [userId] }), step],
    );
    try {
      await writer.record({ actorId: userId, actorRole: invite.role, action: 'user.invite.redeem', result: 'success', resourceType: 'user_invite', resourceRef: invite.id, traceId: caller.traceId }, { transaction });
    } catch {
      throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    }
  });
}
