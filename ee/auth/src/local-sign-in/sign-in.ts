import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ANONYMOUS_ACTOR_ID, ExtensionRefusal, type AuditSink, type LocalLoginRequest, type LocalMfaRequest } from '@neburyx/contracts';
import type pg from 'pg';
import { normalizeSignInName, signInNameOf } from '../accounts/sign-in-name.js';
import { openSecret, sealSecret } from '../authenticator/secret-box.js';
import { inTransaction } from '../database.js';
import { matchTotpStep, newTotpSecret } from '../authenticator/totp.js';
import { acceptTotpStep } from '../authenticator/used-step.js';
import { clearFailures, countFailure, type LockedAccount, type LockoutSettings } from '../lockout/lockout.js';
import type { HashingQueue } from '../password/hashing-queue.js';
import { unmatchableHash, verifyPassword } from '../password/password-hash.js';
import type { SessionStore } from '../sessions/store.js';
import type { SignInThrottle } from '../sign-in-limits/throttle.js';
import { accountOfId, accountOfName, type LocalAccount, type LocalAccounts } from './accounts.js';
import type { ChallengeAccount, LoginChallenges } from './challenges.js';

const SIGN_IN_ACTION = 'auth.signin';
/** Read by the overview of administrators, so it has a name of its own. */
const BREAK_GLASS_SIGN_IN_ACTION = 'auth.break_glass.signin';
const BUSY_RETRY_MS = 1000;

const NO_PASSWORD = unmatchableHash();
/** Stands in where there is no authenticator, so that a code is checked all the same. */
const NO_AUTHENTICATOR = newTotpSecret();

export interface LocalSignIn {
  readonly pool: pg.Pool;
  readonly accounts: LocalAccounts;
  /** Asked before anything else where only the break-glass account signs in; false refuses the address. */
  readonly allows: (clientAddress: string | undefined) => boolean;
  /** Asked as an attempt begins where it is on the break-glass account; gives what to tell of its failure. */
  readonly breakGlassAttempt?: () => Promise<(traceId: string) => Promise<void>>;
  readonly totpKey: Buffer;
  readonly hashing: HashingQueue;
  readonly challenges: LoginChallenges;
  readonly sessions: Pick<SessionStore, 'issue'>;
  readonly writer: AuditSink;
  readonly refusalAudit: AuditSink;
  readonly onUnrecorded: () => void;
  readonly throttle: SignInThrottle;
  readonly lockout: LockoutSettings;
  readonly onLocked: (account: LockedAccount, traceId: string) => Promise<void>;
  /** Told when the key does not open the authenticator of an account whose password was right: the key changed, not the person's code. */
  readonly onAuthenticatorUnopenable: (userId: string, traceId: string) => void;
}

/** What the sign-in of one account is recorded as: the break-glass one by its own action, with the address it came from. */
const recordedAs = ({ accounts }: LocalSignIn, account: LocalAccount | undefined, { clientAddress }: SignInCaller) =>
  accounts === 'break-glass' && account !== undefined ? { action: BREAK_GLASS_SIGN_IN_ACTION, ...(clientAddress === undefined ? {} : { detail: { clientAddress } }) } : { action: SIGN_IN_ACTION };

export interface SignInCaller {
  /** The pre-session value the request proved. */
  readonly preSession: string;
  readonly clientAddress: string | undefined;
  readonly traceId: string;
  /** Aborted when the caller has gone: a call still waiting is then not hashed. */
  readonly signal?: AbortSignal;
}

const browserOf = (preSession: string): string => createHash('sha256').update(preSession).digest('base64url');

/** Counts a failure of the account where there is one to count, at the same cost where there is none. */
async function countFor({ pool, lockout, onLocked }: LocalSignIn, account: LocalAccount | undefined, traceId: string): Promise<void> {
  const locked = await inTransaction(pool, (client) => countFailure(client, account?.userId ?? ANONYMOUS_ACTOR_ID, lockout));
  if (locked && account !== undefined) await onLocked(account, traceId);
}

/** The break-glass sign-in is closed to an address it does not allow, before any lookup, limit or hash. */
export async function refuseOutsider({ accounts, allows, refusalAudit, onUnrecorded }: LocalSignIn, { clientAddress, traceId }: Pick<SignInCaller, 'traceId'> & { readonly clientAddress?: string | undefined }): Promise<void> {
  if (accounts !== 'break-glass' || allows(clientAddress)) return;
  await refusalAudit.record({ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: 'access.denied', result: 'denied', traceId }).catch(onUnrecorded);
  throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
}

export async function passwordStep(signIn: LocalSignIn, { name, password }: LocalLoginRequest, caller: SignInCaller): Promise<string> {
  const { pool, hashing, challenges, throttle } = signIn;
  // before anything that depends on the name: a refusal by a limit is the same for every name
  const { clientAddress } = caller;
  const admission = signIn.accounts === 'break-glass' ? await throttle.admitBreakGlass({ clientAddress }) : await throttle.admit({ name: normalizeSignInName(name), clientAddress });
  if (!admission.admitted) {
    // the limit on everybody is the server being busy, not this person asking too often
    throw new ExtensionRefusal({ code: 'RATE_LIMITED', retryAfterMs: admission.retryAfterMs, ...(admission.limit === 'total' ? { reason: 'busy' as const } : {}) });
  }
  // the account is read inside the queue's place, so that a full queue costs the database nothing
  const looked = await hashing.run(async () => {
    // no account has an empty name: a name that cannot be one still costs the same read
    const account = await accountOfName(pool, signInNameOf(name) ?? '', signIn.accounts);
    const usable = account !== undefined && !account.locked ? account : undefined;
    const matched = await verifyPassword(password, usable?.passwordHash ?? NO_PASSWORD);
    return { account, usable, passwordOk: usable !== undefined && matched };
  }, caller.signal);
  if (!looked.ok) throw new ExtensionRefusal({ code: 'RATE_LIMITED', reason: 'busy', retryAfterMs: BUSY_RETRY_MS });
  const { account, usable, passwordOk } = looked.value;
  await countFor(signIn, usable?.enrolled === true && !passwordOk ? usable : undefined, caller.traceId);
  const browser = browserOf(caller.preSession);
  return challenges.open(
    account === undefined ? { browser, account: undefined, passwordOk: false } : { browser, account: { userId: account.userId, credentialVersion: account.credentialVersion, credentialDigest: digestOf(signIn, account) }, passwordOk },
  );
}

/** Whether the code is right and was not used before. Without an account it is checked against a stand-in, which costs the same. */
async function codeAccepted({ pool, totpKey }: LocalSignIn, account: LocalAccount | undefined, code: string): Promise<boolean> {
  const enrolled = account?.enrolled === true ? account : undefined;
  const context = { use: 'credential', bound: [enrolled?.userId ?? ANONYMOUS_ACTOR_ID] } as const;
  const secret = openSecret(totpKey, enrolled?.totpSecret ?? sealSecret(totpKey, NO_AUTHENTICATOR, context), context);
  const step = matchTotpStep(secret ?? NO_AUTHENTICATOR, code, new Date());
  if (enrolled === undefined || secret === undefined || step === undefined) return false;
  return acceptTotpStep(pool, enrolled.userId, step, enrolled.credentialVersion, enrolled.passwordHash);
}

/** Whether the key opens the account's authenticator. */
const authenticatorOpens = ({ totpKey }: LocalSignIn, { userId, totpSecret }: LocalAccount): boolean =>
  openSecret(totpKey, totpSecret, { use: 'credential', bound: [userId] }) !== undefined;

const digestOf = ({ totpKey }: LocalSignIn, { passwordHash }: LocalAccount): string => createHmac('sha256', totpKey).update(`login-challenge\0${passwordHash}`).digest('base64url');

/** Whether the account still has the credentials the password step saw; for a name that was no account, whether it still is none. */
function unchanged(signIn: LocalSignIn, held: ChallengeAccount | undefined, account: LocalAccount | undefined): boolean {
  if (held === undefined || account === undefined) return held === account;
  return held.credentialVersion === account.credentialVersion && timingSafeEqual(Buffer.from(held.credentialDigest), Buffer.from(digestOf(signIn, account)));
}

function startSession(signIn: LocalSignIn, held: ChallengeAccount, caller: SignInCaller): Promise<string | undefined> {
  const { sessions, writer } = signIn;
  // read again under the person's lock: a disable or a change of credentials that committed first leaves no session
  return sessions.issue(held.userId, async (client, transaction) => {
    // first, as it holds the credentials' row: no failure can lock the account between the read and the session
    if (!(await clearFailures(client, held.userId))) return false;
    const account = await accountOfId(client, held.userId, signIn.accounts);
    if (account === undefined || !account.enrolled || !unchanged(signIn, held, account)) return false;
    try {
      await writer.record({ actorId: held.userId, actorRole: account.role, ...recordedAs(signIn, account, caller), result: 'success', traceId: caller.traceId }, { transaction });
    } catch {
      throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    }
    return true;
  });
}

export async function codeStep(signIn: LocalSignIn, { challenge, code }: LocalMfaRequest, caller: SignInCaller): Promise<string> {
  const { pool, challenges, refusalAudit, onUnrecorded } = signIn;
  // before anything is judged, so that an unlock during the attempt leaves its failure out of the count
  const failed = signIn.accounts === 'break-glass' ? await signIn.breakGlassAttempt?.() : undefined;
  const held = await challenges.take(challenge);
  // a token that was never given says nothing about any account, so it costs no read; every given one costs one
  const account = held === undefined ? undefined : await accountOfId(pool, held.account?.userId ?? ANONYMOUS_ACTOR_ID, signIn.accounts);
  // a challenge is for the browser that asked and for the credentials it saw; otherwise no code of the account is spent
  const current = held?.browser === browserOf(caller.preSession) && unchanged(signIn, held.account, account);
  const accepted = await codeAccepted(signIn, current ? account : undefined, code).catch((error: unknown) => {
    // the sign-in is refused already: an error here would set this refusal apart from the others
    if (held?.passwordOk === true) throw error;
    return false;
  });
  const token = accepted && held?.account !== undefined && held.passwordOk ? await startSession(signIn, held.account, caller) : undefined;
  if (token !== undefined) return token;
  // a wrong code counts only after a right password: before that the password step counted the attempt
  const wrongCode = current && held.passwordOk && !accepted && account?.enrolled === true && !account.locked;
  // an authenticator the key cannot open is not the person's mistake: it counts toward no lock and no break-glass alert
  const unopenable = wrongCode && account !== undefined && !authenticatorOpens(signIn, account) ? account : undefined;
  if (held !== undefined) await countFor(signIn, wrongCode && unopenable === undefined ? account : undefined, caller.traceId);
  if (unopenable !== undefined) signIn.onAuthenticatorUnopenable(unopenable.userId, caller.traceId);
  // an account disabled since the password step is no longer an active one, and is not named
  const actor = account === undefined ? { actorId: ANONYMOUS_ACTOR_ID, actorRole: null } : { actorId: account.userId, actorRole: account.role };
  await refusalAudit.record({ ...actor, ...recordedAs(signIn, account, caller), result: 'refused', traceId: caller.traceId }).catch(onUnrecorded);
  if (unopenable === undefined) await failed?.(caller.traceId);
  throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'sign-in-failed' });
}
