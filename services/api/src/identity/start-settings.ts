import { isLoopbackHost } from '../exposure.js';
import { parseServerSettings, type ServerSettings } from './server-settings.js';
import { listenerFits } from './transport.js';

export const LOOPBACK_PUBLISH_MESSAGE = 'server.public_url is http: publish the port of this container on the loopback address only, or anyone who can reach it can read the sessions';

export type IdentityServer =
  | { readonly ok: true; readonly settings: ServerSettings; readonly origin: string; readonly cleartextInContainer: boolean }
  | { readonly ok: false; readonly problems: readonly string[] };

/** The `server` settings of a start with a sign-in mode, which needs the address browsers use. */
export function identityServerOf(block: unknown, listener: { readonly host: string; readonly inContainer: boolean }): IdentityServer {
  const parsed = parseServerSettings(block);
  if (!parsed.ok) return { ok: false, problems: parsed.keys.map((key) => `${key} is not a value that is allowed`) };
  const { publicAddress } = parsed.settings;
  if (publicAddress === undefined) return { ok: false, problems: ['server.public_url is required where auth.mode is set'] };
  if (!listenerFits(parsed.settings, { loopback: isLoopbackHost(listener.host), inContainer: listener.inContainer })) {
    return { ok: false, problems: ['server.public_url is http, so outside a container NEBURYX_HOST must be a loopback address'] };
  }
  return { ok: true, settings: parsed.settings, origin: publicAddress.origin, cleartextInContainer: !publicAddress.https && listener.inContainer };
}
