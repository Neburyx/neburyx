import { ExtensionRefusal, openedInviteSchema, redeemLinkRequestSchema, type SignInRoute } from '@neburyx/contracts';
import { cookieName, readCookie } from '../request-proof/cookies.js';
import type { PreSessionValues } from '../request-proof/pre-session.js';
import { acceptInvite, openInvite, type Redemption } from './redeem.js';

const BODY_LIMIT = 8 * 1024;

export interface RedeemSetting {
  readonly https: boolean;
  readonly preSession: PreSessionValues;
}

/** `installation` is asked at each request: it gives nothing where accounts are not kept here, and then no link lives. */
export function redeemRoute(installation: () => (Redemption & RedeemSetting) | undefined): SignInRoute {
  return {
    method: 'POST',
    url: '/v1/auth/local/links/redeem',
    permission: 'public',
    bodyLimit: BODY_LIMIT,
    requestSchema: redeemLinkRequestSchema,
    responseSchema: openedInviteSchema,
    handler: async (request) => {
      const held = installation();
      const body = redeemLinkRequestSchema.parse(request.body);
      const cookie = request.headers['cookie'];
      // the application has refused a request without the value and its proof before this runs
      const value = held === undefined ? undefined : readCookie(typeof cookie === 'string' ? cookie : undefined, cookieName('preSession', held.https), (text) => held.preSession.isValid(text));
      if (held === undefined || value === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const caller = { preSession: value, stillValid: () => held.preSession.isValid(value), traceId: request.traceId, ...(request.signal === undefined ? {} : { signal: request.signal }) };
      if (!('password' in body)) return { body: await openInvite(held, body.token, caller) };
      await acceptInvite(held, body, caller);
      return {};
    },
  };
}
