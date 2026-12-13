import type { ProfileExtension } from '@neburyx/contracts';
import { createPreSessionValues, createRequestChecks, createRequestGuard, proofOf } from '@neburyx/ee-auth/testing';
import type { ServerSettings } from '../identity/server-settings.js';

const TOKEN = 'A'.repeat(43);
/** A request under a session cookie, to the address `app.inject` uses, with and without its proof. */
export const UNPROVED = { cookie: `nbx_session=${TOKEN}` };
export const PROVED = { ...UNPROVED, 'x-neburyx-proof': proofOf('session', TOKEN) };

// `app.inject` names its port, which a browser would leave out, so that the rigs' own requests pass the loopback rule
const SERVER: ServerSettings = { publicAddress: { origin: 'http://localhost', host: 'localhost:80', https: false }, isTrustedProxy: () => false };

/** The request check of a sign-in mode, mounted over whoever the test's resolver says the person is. */
export function sessionGuard(): { readonly identity: ProfileExtension; readonly server: ServerSettings } {
  const preSession = createPreSessionValues();
  const guard = createRequestGuard({ checks: createRequestChecks({ origin: 'http://localhost', preSession }), preSession, https: false, store: { renew: async () => undefined }, onRenewalFailure: () => undefined });
  return { identity: { name: 'identity', routeGroups: [], requestGuard: () => guard }, server: SERVER };
}
