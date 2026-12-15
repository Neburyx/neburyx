import { changePasswordRequestSchema, ExtensionRefusal, type AuditSink, type SignInRoute } from '@neburyx/contracts';
import { accountOfId } from '../local-sign-in/accounts.js';
import { setCookie } from '../request-proof/cookies.js';
import { changePassword, type PasswordChange } from './change.js';

const BODY_LIMIT = 8 * 1024;
const ACCESS_DENIED_ACTION = 'access.denied';

export interface PasswordChangeSetting {
  /** Absent where no local accounts are kept: then nobody has a password to change. */
  readonly local: PasswordChange | undefined;
  readonly https: boolean;
  readonly sessionToken: (cookie: string | undefined) => string | undefined;
  /** The person of a session that is still live. */
  readonly personOf: (token: string) => Promise<unknown>;
  /** The queued handle: a refusal is recorded without holding the answer. */
  readonly audit: AuditSink;
  readonly onUnrecorded: () => void;
}

export function passwordChangeRoute(installation: () => PasswordChangeSetting): SignInRoute {
  return {
    method: 'POST',
    url: '/v1/me/password',
    permission: 'principal',
    bodyLimit: BODY_LIMIT,
    requestSchema: changePasswordRequestSchema,
    handler: async (request) => {
      const { local, https, sessionToken, personOf, audit, onUnrecorded } = installation();
      const cookie = request.headers['cookie'];
      const token = sessionToken(typeof cookie === 'string' ? cookie : undefined);
      const { principal, traceId } = request;
      if (principal === undefined || token === undefined) throw new ExtensionRefusal({ code: 'UNAUTHENTICATED' });
      const account = local === undefined ? undefined : await accountOfId(local.pool, principal.id, local.accounts);
      if (local === undefined || account === undefined) {
        // disabled or signed out since the request was let in: that is no refusal of a person
        if ((await personOf(token)) === undefined) throw new ExtensionRefusal({ code: 'UNAUTHENTICATED' });
        // a person who signs in through a provider has no password here
        await audit.record({ actorId: principal.id, actorRole: principal.role, action: ACCESS_DENIED_ACTION, result: 'denied', traceId }).catch(onUnrecorded);
        throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
      }
      const caller = { userId: principal.id, role: principal.role, sessionToken: token, traceId, ...(request.signal === undefined ? {} : { signal: request.signal }) };
      const renewed = await changePassword(local, account, changePasswordRequestSchema.parse(request.body), caller);
      return { cookies: [setCookie('session', renewed, https)] };
    },
  };
}
