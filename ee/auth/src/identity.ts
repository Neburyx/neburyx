import { accessTotals } from './accounts/access-totals.js';
import { createAccountChanges } from './accounts/account-changes.js';
import { directoryAccountKind, userDirectory } from './accounts/user-directory.js';
import { createConsoleTeams } from './teams/console-teams.js';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { AuditSink, ExtensionLogger, ProfileExtension, RequestGuard, SignInRoute } from '@neburyx/contracts';
import type pg from 'pg';
import { z } from 'zod';
import { accountSubcommands } from './accounts/account-commands.js';
import { createAdminCommand } from './admin/command.js';
import { readTotpKey } from './authenticator/totp-key.js';
import { breakGlassSubcommand } from './break-glass/command.js';
import { breakGlassStartProblems } from './break-glass/start-check.js';
import { countBreakGlassFailure } from './break-glass/alert.js';
import { createAllowlist } from './break-glass/allowlist.js';
import { readLinkSecret } from './links/signed-link.js';
import { createLinkCommand } from './links/link-command.js';
import { linkVerifyRoute } from './links/verify-route.js';
import { heedingUnlock } from './break-glass/unlock-mark.js';
import { openPool } from './database.js';
import type { LocalAccounts } from './local-sign-in/accounts.js';
import { createConsoleInvites } from './invites/console.js';
import { inviteSubcommand } from './invites/invite-command.js';
import { redeemRoute } from './invites/redeem-route.js';
import { createMemoryLoginChallenges } from './local-sign-in/challenges.js';
import { localSignInRoutes } from './local-sign-in/routes.js';
import { announceLockout, type LockedAccount, type LockoutSettings } from './lockout/lockout.js';
import { passwordChangeRoute } from './password-change/route.js';
import { loadCommonPasswords } from './password/common-passwords.js';
import { createHashingQueue, type HashingQueue } from './password/hashing-queue.js';
import { createRequestChecks, type RequestChecks } from './request-proof/check.js';
import { clearedCookie } from './request-proof/cookies.js';
import { createRequestGuard } from './request-proof/guard.js';
import { createPreSessionValues } from './request-proof/pre-session.js';
import { recoveryLinkSubcommand } from './recovery/recovery-command.js';
import { sessionCleanupTask } from './sessions/cleanup-task.js';
import { createSessionResolver } from './sessions/resolver.js';
import { parseSessionSettings, type SessionLimits } from './sessions/settings.js';
import { configureSignIn } from './settings.js';
import { createPendingSignIns } from './sso/pending.js';
import { createOidcProvider } from './sso/provider.js';
import { createSsoRoutes } from './sso/routes.js';
import { createSignOutPasses, type SignOutPasses } from './sso/sign-out.js';
import { createSessionStore, type SessionStore } from './sessions/store.js';
import { parseThrottlingSettings } from './sign-in-limits/settings.js';
import { createMemorySignInThrottle, type SignInThrottle } from './sign-in-limits/throttle.js';

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL('../../migrations', import.meta.url));
const POOL_SIZE = 4;
/** The connections of the changes an Administrator makes to invites, apart from those of the sessions, which such a change reads while it holds one. */
const CONSOLE_POOL_SIZE = 2;
const SIGN_OUT_ACTION = 'auth.signout';

interface Configured {
  readonly https: boolean;
  readonly limits: SessionLimits;
  readonly checks: RequestChecks;
  readonly preSession: ReturnType<typeof createPreSessionValues>;
  readonly organization: string | undefined;
  readonly publicOrigin: string;
  /** What a sign-in with a password needs, and which accounts have one here. */
  readonly accounts: { readonly totpKey: Buffer; readonly common: ReadonlySet<string>; readonly accounts: LocalAccounts };
  readonly lockout: LockoutSettings;
  readonly throttle: SignInThrottle;
  readonly allows: (clientAddress: string | undefined) => boolean;
}

/** The code of sign-in, loaded wherever `auth.mode` is set. A test gives the throttle it wants to look into, or the queue it wants to fill. */
export function createIdentityExtension({ createThrottle = createMemorySignInThrottle, hashing = createHashingQueue() }: { readonly createThrottle?: typeof createMemorySignInThrottle; readonly hashing?: HashingQueue } = {}): ProfileExtension {
  let configured: Configured | undefined;
  let opened: SessionStore | undefined;
  let audit: AuditSink | undefined;
  let logger: ExtensionLogger | undefined;
  let writer: AuditSink | undefined;
  let database: { readonly pool: pg.Pool; readonly newId: () => string } | undefined;
  let consolePool: pg.Pool | undefined;
  /** Set in the sso mode alone. */
  let signOutPasses: SignOutPasses | undefined;
  const challenges = createMemoryLoginChallenges();
  let mode: 'sso' | 'user_based' | undefined;
  let issuer: string | undefined;
  let startKey: Buffer | undefined;
  let linkSecret: Buffer | undefined;
  let requireSignature = false;

  const settled = (): Configured => {
    if (configured === undefined) throw new Error('the sign-in code was not configured');
    return configured;
  };
  const openedStore = (): SessionStore => {
    if (opened === undefined) throw new Error('the sessions are not open');
    return opened;
  };
  // the resolver and the guard are taken before the stores are opened, so they reach the store when a request comes
  const store: SessionStore = {
    issue: (userId, check) => openedStore().issue(userId, check),
    issueFor: (person, check) => openedStore().issueFor(person, check),
    endBy: (client, token, at) => openedStore().endBy(client, token, at),
    lookup: (token) => openedStore().lookup(token),
    personNow: (userId) => openedStore().personNow(userId),
    renew: (token) => openedStore().renew(token),
    revoke: (token) => openedStore().revoke(token),
    revokeAll: (client, userId, options) => openedStore().revokeAll(client, userId, options),
    expiryOf: (client, token) => openedStore().expiryOf(client, token),
    standingOf: (token) => openedStore().standingOf(token),
    deleteDead: () => openedStore().deleteDead(),
  };

  const signOut: SignInRoute = {
    method: 'POST',
    url: '/v1/auth/logout',
    permission: 'principal',
    withoutRole: true,
    requestSchema: z.strictObject({}).optional(),
    handler: async (request) => {
      const { checks, https } = settled();
      const cookie = request.headers['cookie'];
      const token = checks.sessionToken(typeof cookie === 'string' ? cookie : undefined);
      // of two sign-outs at once, the one that ended the session records it
      const ended = token !== undefined && (await store.revoke(token));
      if (ended && request.principal !== undefined) {
        const lost = () => logger?.warn({ event: 'identity.audit_failed' }, 'a sign-out could not be recorded');
        if (audit === undefined) lost();
        else await audit.record({ actorId: request.principal.id, actorRole: request.principal.role, action: SIGN_OUT_ACTION, result: 'success', traceId: request.traceId }).catch(lost);
      }
      const cleared = [clearedCookie('session', https), clearedCookie('preSession', https)];
      return { cookies: ended && signOutPasses !== undefined ? [...cleared, signOutPasses.issue()] : cleared };
    },
  };

  const signInRefusalAudit: AuditSink = {
    record: (event) => (audit === undefined ? Promise.reject(new Error('no audit sink')) : audit.record(event)),
  };
  const onLocked = (account: LockedAccount, traceId: string) => announceLockout(signInRefusalAudit, logger, account, traceId);
  const onAuthenticatorUnopenable = (userId: string, traceId: string): void =>
    logger?.warn({ event: 'identity.authenticator_key_mismatch', userId, traceId }, 'the key in the variable auth.totp_key_env does not open the authenticator of an account, so its sign-in fails with no count against the account');
  const breakGlassAttempt = async () => {
    const since = await settled().throttle.breakGlassEpoch();
    return async (traceId: string): Promise<void> => {
      if (database !== undefined) await countBreakGlassFailure({ throttle: settled().throttle, since, pool: database.pool, audit: signInRefusalAudit, logger }, traceId);
    };
  };
  const redeem = redeemRoute(() => {
    const { accounts, https, preSession, organization, lockout } = settled();
    // invites and recovery links are of user-based sign-in alone
    if (mode !== 'user_based' || database === undefined || writer === undefined) return undefined;
    return { ...database, ...accounts, writer, organization, hashing, https, preSession, lockout, onLocked };
  });
  const localSignIn = localSignInRoutes(() => {
    const { accounts, https, lockout, throttle, allows } = settled();
    if (database === undefined || writer === undefined) return undefined;
    const onUnrecorded = () => logger?.warn({ event: 'identity.audit_failed' }, 'a refused sign-in could not be recorded');
    return { pool: database.pool, accounts: accounts.accounts, totpKey: accounts.totpKey, hashing, challenges, sessions: store, writer, refusalAudit: signInRefusalAudit, onUnrecorded, https, lockout, throttle, onLocked, onAuthenticatorUnopenable, allows, breakGlassAttempt };
  });

  const passwordChange = passwordChangeRoute(() => {
    const { accounts, https, lockout, checks, throttle } = settled();
    const onUnrecorded = () => logger?.warn({ event: 'identity.audit_failed' }, 'a refused password change could not be recorded');
    const local = database === undefined || writer === undefined ? undefined : { pool: database.pool, ...accounts, hashing, sessions: store, writer, lockout, onLocked, breakGlassAttempt, paced: async (userId: string) => {
      const admission = await throttle.admitBreakGlassChange(userId);
      return admission.admitted ? undefined : admission.retryAfterMs;
    } };
    return { local, https, sessionToken: checks.sessionToken, personOf: store.lookup, audit: signInRefusalAudit, onUnrecorded };
  });
  const linkVerify = linkVerifyRoute(() => ({ secret: linkSecret, requireSignature, audit, now: () => new Date(), onUnrecorded: () => logger?.warn({ event: 'identity.audit_failed' }, 'a check of a link could not be recorded') }));
  const keptRoutes = [signOut, redeem, ...localSignIn, passwordChange, linkVerify];
  // the application reads the routes when it is built, after `configure` has added those of the mode
  const signInRoutes: SignInRoute[] = [...keptRoutes];

  return {
    name: 'identity',
    routeGroups: [],
    signInRoutes,
    commands: [createAdminCommand([inviteSubcommand, recoveryLinkSubcommand, ...accountSubcommands(), breakGlassSubcommand]), createLinkCommand()],
    migrationsDirectory: MIGRATIONS_DIRECTORY,
    attachLogger: (given) => {
      logger = given;
    },
    attachAudit: (sink) => {
      audit = sink;
    },
    attachDurableAudit: (durable) => {
      writer = durable;
    },
    configure: async (_ai, env, { signIn }) => {
      if (signIn === undefined) return { ok: false, problems: ['server.public_url is required where auth.mode is set'] };
      const session = parseSessionSettings(signIn.session);
      if (!session.ok) return { ok: false, problems: session.keys.map((key) => `${key} is not a value that is allowed`) };
      const provider = configureSignIn(env, signIn);
      if (!provider.ok) return provider;
      if (signIn.mode === 'user_based' && signIn.totpKeyEnv === undefined) return { ok: false, problems: ['auth.totp_key_env is required where auth.mode is user_based'] };
      // optional with single sign-on, where only the break-glass account keeps an authenticator
      const totpKey = signIn.totpKeyEnv === undefined ? undefined : readTotpKey(signIn.totpKeyEnv, env);
      if (signIn.totpKeyEnv !== undefined && totpKey === undefined) return { ok: false, problems: ['the variable auth.totp_key_env names must hold 32 bytes in base64'] };
      const secret = signIn.links === undefined ? undefined : readLinkSecret(signIn.links.secretEnv, env);
      if (signIn.links !== undefined && secret === undefined) return { ok: false, problems: ['the variable links.secret_env names must hold at least 32 bytes in base64'] };
      linkSecret = secret;
      requireSignature = signIn.links?.requireSignature === true;
      mode = signIn.mode;
      issuer = signIn.mode === 'sso' ? signIn.sso?.issuer : undefined;
      startKey = totpKey;
      // with no key there is no account to open, and a sign-in is still refused at the same cost as any
      const accounts: Configured['accounts'] = { totpKey: totpKey ?? randomBytes(32), common: loadCommonPasswords(), accounts: signIn.mode === 'sso' ? 'break-glass' : 'every' };
      const throttling = parseThrottlingSettings(signIn.lockout, signIn.limits);
      if (!throttling.ok) return { ok: false, problems: throttling.keys.map((key) => `${key} is not a value that is allowed`) };
      const throttle = heedingUnlock(createThrottle(throttling.limits, (refused) => logger?.warn({ event: 'identity.sign_in_limited', refused }, 'sign-in attempts were refused by a limit')), () => {
        if (database === undefined) throw new Error('the sessions are not open');
        return database.pool;
      });
      const { origin, protocol } = new URL(signIn.publicOrigin);
      const preSession = createPreSessionValues();
      configured = { https: protocol === 'https:', limits: session.limits, checks: createRequestChecks({ origin, preSession }), preSession, organization: signIn.organization, publicOrigin: origin, accounts, lockout: throttling.lockout, throttle, allows: createAllowlist(signIn.breakGlass?.allowedCidrs) };
      signInRoutes.length = keptRoutes.length;
      signOutPasses = signIn.mode === 'sso' ? createSignOutPasses({ https: protocol === 'https:' }) : undefined;
      if (signIn.mode === 'sso' && signOutPasses !== undefined) {
        const clientOfProvider = createOidcProvider({ settings: signIn.sso, clientSecret: env[signIn.sso.clientSecretEnv] ?? '' });
        signInRoutes.push(
          ...createSsoRoutes({
            publicOrigin: origin,
            provider: clientOfProvider,
            roles: signIn.sso.roles,
            groupsClaim: signIn.sso.groupsClaim,
            pending: createPendingSignIns(),
            signOutPasses,
            throttle,
            sessions: store,
            newId: () => {
              if (database === undefined) throw new Error('the sessions are not open');
              return database.newId();
            },
            durableAudit: () => writer,
            audit: () => audit,
            logger: () => logger,
          }),
        );
      }
      return provider;
    },
    sourceAccessTotals: async (sourceIds) => {
      if (database === undefined || mode === undefined || (mode === 'sso' && issuer === undefined)) throw new Error('account storage is unavailable');
      return accessTotals(database.pool, sourceIds, mode, issuer);
    },
    directoryAccountKind: async (personId) => {
      if (database === undefined || mode === undefined || (mode === 'sso' && issuer === undefined)) throw new Error('account storage is unavailable');
      return directoryAccountKind(database.pool, mode, issuer, personId);
    },
    userDirectory: async (request) => {
      if (database === undefined || mode === undefined || (mode === 'sso' && issuer === undefined)) throw new Error('account storage is unavailable');
      return userDirectory(database.pool, mode, issuer, request);
    },
    accountChanges: () => {
      if (mode !== 'user_based' || consolePool === undefined || writer === undefined) return undefined;
      return createAccountChanges({ pool: consolePool, writer });
    },
    consoleTeams: () => {
      if (database === undefined || mode === undefined || (mode === 'sso' && issuer === undefined)) return undefined;
      const writing = consolePool === undefined || writer === undefined ? undefined : { pool: consolePool, writer, newId: database.newId };
      return createConsoleTeams({ pool: database.pool, mode, issuer, ...(writing === undefined ? {} : { writing }) });
    },
    userInvites: () => {
      if (mode !== 'user_based' || database === undefined || consolePool === undefined || writer === undefined) return undefined;
      return createConsoleInvites({ pool: consolePool, newId: database.newId, writer, publicOrigin: settled().publicOrigin, totpKey: settled().accounts.totpKey });
    },
    principalResolver: () => createSessionResolver({ checks: { sessionToken: (cookie) => settled().checks.sessionToken(cookie) }, store }),
    requestGuard: (): RequestGuard => {
      const { checks, preSession, https } = settled();
      return createRequestGuard({ checks, preSession, https, store, onRenewalFailure: () => logger?.warn({ event: 'identity.renewal_failed' }, 'a session could not be renewed') });
    },
    maintenanceTasks: () => [sessionCleanupTask(store)],
    openStores: (context) => {
      const pool = openPool(context, POOL_SIZE);
      opened = createSessionStore({ pool, limits: settled().limits });
      database = { pool, newId: context.newId };
      const own = openPool(context, CONSOLE_POOL_SIZE);
      consolePool = own;
      let closing: Promise<void> | undefined;
      return {
        close: () => (closing ??= Promise.all([pool.end(), own.end()]).then(() => undefined)),
        startProblems: async () => (mode === 'sso' ? breakGlassStartProblems(pool, startKey) : []),
      };
    },
  };
}
