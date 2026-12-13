import { createHash } from 'node:crypto';
import { ExtensionRefusal, openedLinkSchema, redeemLinkRequestSchema, type OpenedLink, type SignInRoute } from '@neburyx/contracts';
import { openRecovery, replaceAuthenticator, resetPassword, type Recovery } from '../recovery/redeem.js';
import { cookieName, readCookie } from '../request-proof/cookies.js';
import type { PreSessionValues } from '../request-proof/pre-session.js';
import { acceptInvite, openInvite, type Caller } from './redeem.js';

const BODY_LIMIT = 8 * 1024;

export interface RedeemSetting {
  readonly https: boolean;
  readonly preSession: PreSessionValues;
}

/** Opens a link by what it is for; a link nobody can use is for nothing, and is answered as one that never was. */
async function openLink(recovery: Recovery, token: string, caller: Caller): Promise<OpenedLink> {
  const found = await recovery.pool.query<{ purpose: 'invite' | 'password_reset' | 'mfa_reset' }>('SELECT purpose FROM user_invites WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()', [createHash('sha256').update(token).digest()]);
  const purpose = found.rows[0]?.purpose;
  if (purpose === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
  return purpose === 'invite' ? openInvite(recovery, token, caller) : openRecovery(recovery, token, purpose, caller);
}

/** `installation` is asked at each request: it gives nothing where accounts are not kept here, and then no link lives. */
export function redeemRoute(installation: () => (Recovery & RedeemSetting) | undefined): SignInRoute {
  return {
    method: 'POST',
    url: '/v1/auth/local/links/redeem',
    permission: 'public',
    bodyLimit: BODY_LIMIT,
    requestSchema: redeemLinkRequestSchema,
    responseSchema: openedLinkSchema,
    handler: async (request) => {
      const held = installation();
      const body = redeemLinkRequestSchema.parse(request.body);
      const cookie = request.headers['cookie'];
      // the application has refused a request without the value and its proof before this runs
      const value = held === undefined ? undefined : readCookie(typeof cookie === 'string' ? cookie : undefined, cookieName('preSession', held.https), (text) => held.preSession.isValid(text));
      if (held === undefined || value === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const caller = { preSession: value, stillValid: () => held.preSession.isValid(value), traceId: request.traceId, ...(request.signal === undefined ? {} : { signal: request.signal }) };
      // each form finishes one purpose only: with a link of another, it finds no link
      if ('currentPassword' in body) await replaceAuthenticator(held, body, caller);
      else if (!('password' in body)) return { body: await openLink(held, body.token, caller) };
      else if ('ticket' in body) await acceptInvite(held, body, caller);
      else await resetPassword(held, body, caller);
      return {};
    },
  };
}
