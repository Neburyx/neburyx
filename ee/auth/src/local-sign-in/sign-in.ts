import { createHash } from 'node:crypto';
import { ANONYMOUS_ACTOR_ID, ExtensionRefusal, type AuditSink, type LocalLoginRequest, type LocalMfaRequest } from '@neburyx/contracts';
import type pg from 'pg';
import { signInNameOf } from '../accounts/sign-in-name.js';
import { openSecret, sealSecret } from '../authenticator/secret-box.js';
import { matchTotpStep, newTotpSecret } from '../authenticator/totp.js';
import { acceptTotpStep } from '../authenticator/used-step.js';
import type { HashingQueue } from '../password/hashing-queue.js';
import { unmatchableHash, verifyPassword } from '../password/password-hash.js';
import type { SessionStore } from '../sessions/store.js';
import { accountOfId, accountOfName, type LocalAccount } from './accounts.js';
import type { ChallengeAccount, LoginChallenges } from './challenges.js';

const SIGN_IN_ACTION = 'auth.signin';
const BUSY_RETRY_MS = 1000;

const NO_PASSWORD = unmatchableHash();
/** Stands in where there is no authenticator, so that a code is checked all the same. */
const NO_AUTHENTICATOR = newTotpSecret();

export interface LocalSignIn {
  readonly pool: pg.Pool;
  readonly totpKey: Buffer;
  readonly hashing: HashingQueue;
  readonly challenges: LoginChallenges;
  readonly sessions: Pick<SessionStore, 'issue'>;
  readonly writer: AuditSink;
  readonly refusalAudit: AuditSink;
  readonly onUnrecorded: () => void;
}

export interface SignInCaller {
  /** The pre-session value the request proved. */
  readonly preSession: string;
  readonly traceId: string;
  /** Aborted when the caller has gone: a call still waiting is then not hashed. */
  readonly signal?: AbortSignal;
}

const browserOf = (preSession: string): string => createHash('sha256').update(preSession).digest('base64url');

export async function passwordStep({ pool, hashing, challenges }: LocalSignIn, { name, password }: LocalLoginRequest, caller: SignInCaller): Promise<string> {
  // the account is read inside the queue's place, so that a full queue costs the database nothing
  const looked = await hashing.run(async () => {
    // no account has an empty name: a name that cannot be one still costs the same read
    const account = await accountOfName(pool, signInNameOf(name) ?? '');
    const usable = account !== undefined && !account.locked ? account : undefined;
    const matched = await verifyPassword(password, usable?.passwordHash ?? NO_PASSWORD);
    return { account, passwordOk: usable !== undefined && matched };
  }, caller.signal);
  if (!looked.ok) throw new ExtensionRefusal({ code: 'RATE_LIMITED', reason: 'busy', retryAfterMs: BUSY_RETRY_MS });
  const { account, passwordOk } = looked.value;
  const browser = browserOf(caller.preSession);
  return challenges.open(
    account === undefined ? { browser, account: undefined, passwordOk: false } : { browser, account: { userId: account.userId, credentialVersion: account.credentialVersion }, passwordOk },
  );
}

/** Whether the code is right and was not used before. Without an account it is checked against a stand-in, which costs the same. */
async function codeAccepted({ pool, totpKey }: LocalSignIn, account: LocalAccount | undefined, code: string): Promise<boolean> {
  const enrolled = account?.enrolled === true ? account : undefined;
  const context = { use: 'credential', bound: [enrolled?.userId ?? ANONYMOUS_ACTOR_ID] } as const;
  const secret = openSecret(totpKey, enrolled?.totpSecret ?? sealSecret(totpKey, NO_AUTHENTICATOR, context), context);
  const step = matchTotpStep(secret ?? NO_AUTHENTICATOR, code, new Date());
  if (enrolled === undefined || secret === undefined || step === undefined) return false;
  return acceptTotpStep(pool, enrolled.userId, step, enrolled.credentialVersion);
}

function startSession({ sessions, writer }: LocalSignIn, held: ChallengeAccount, caller: SignInCaller): Promise<string | undefined> {
  // read again under the person's lock: a disable or a change of credentials that committed first leaves no session
  return sessions.issue(held.userId, async (client, transaction) => {
    const account = await accountOfId(client, held.userId);
    if (account === undefined || account.locked || !account.enrolled || account.credentialVersion !== held.credentialVersion) return false;
    try {
      await writer.record({ actorId: held.userId, actorRole: account.role, action: SIGN_IN_ACTION, result: 'success', traceId: caller.traceId }, { transaction });
    } catch {
      throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    }
    return true;
  });
}

export async function codeStep(signIn: LocalSignIn, { challenge, code }: LocalMfaRequest, caller: SignInCaller): Promise<string> {
  const { pool, challenges, refusalAudit, onUnrecorded } = signIn;
  const held = await challenges.take(challenge);
  // a token that was never given says nothing about any account, so it costs no read; every given one costs one
  const account = held === undefined ? undefined : await accountOfId(pool, held.account?.userId ?? ANONYMOUS_ACTOR_ID);
  // a challenge is for the browser that asked and for the credentials it saw; otherwise no code of the account is spent
  const current = held?.browser === browserOf(caller.preSession) && held.account?.credentialVersion === account?.credentialVersion;
  const accepted = await codeAccepted(signIn, current ? account : undefined, code).catch((error: unknown) => {
    // the sign-in is refused already: an error here would set this refusal apart from the others
    if (held?.passwordOk === true) throw error;
    return false;
  });
  const token = accepted && held?.account !== undefined && held.passwordOk ? await startSession(signIn, held.account, caller) : undefined;
  if (token !== undefined) return token;
  // an account disabled since the password step is no longer an active one, and is not named
  const actor = account === undefined ? { actorId: ANONYMOUS_ACTOR_ID, actorRole: null } : { actorId: account.userId, actorRole: account.role };
  await refusalAudit.record({ ...actor, action: SIGN_IN_ACTION, result: 'refused', traceId: caller.traceId }).catch(onUnrecorded);
  throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'sign-in-failed' });
}
