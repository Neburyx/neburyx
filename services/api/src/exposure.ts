import { isIPv4, isIPv6 } from 'node:net';
import type { IdentityMode } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';

const LOOPBACK_IPV4 = /^127\./;
const LOOPBACK_IPV6 = new Set(['[::1]']);
const MAPPED_LOOPBACK_IPV6 = /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/;
const CONTAINER_FILE = '/.dockerenv';

export function isLoopbackHost(host: string): boolean {
  if (host === 'localhost') return true;
  if (isIPv4(host)) return LOOPBACK_IPV4.test(host);
  if (!isIPv6(host)) return false;
  const address = host.split('%')[0] ?? host;
  const normalised = new URL(`http://[${address}]`).hostname;
  return LOOPBACK_IPV6.has(normalised) || MAPPED_LOOPBACK_IPV6.test(normalised);
}

export function isInContainer(
  env: Readonly<Record<string, string | undefined>>,
  fileExists: (path: string) => boolean,
): boolean {
  return env['NEBURYX_CONTAINER'] === 'true' || fileExists(CONTAINER_FILE);
}

const TLS_IN_FRONT = 'Put TLS in front of it with a reverse proxy listed in server.trusted_proxies, and keep this port from everyone else';

/** A start with a sign-in mode gets here only with an https public address, and the app itself serves no TLS. */
const EXPOSED: Readonly<Record<IdentityMode, string>> = {
  none: 'anyone who can reach this host can use the app, because no sign-in is set (auth.mode)',
  user_based: `this port speaks plain HTTP, so anything sent to it directly, a password included, crosses the network unencrypted. ${TLS_IN_FRONT}`,
  sso: `this port speaks plain HTTP, so anything sent to it directly crosses the network unencrypted. ${TLS_IN_FRONT}`,
};

export function warnIfExposed(logger: FastifyBaseLogger, host: string, inContainer: boolean, identityMode: IdentityMode): void {
  if (inContainer || isLoopbackHost(host)) return;
  logger.warn({ event: 'server.exposed', host }, `Listening on a non-loopback address outside a container: ${EXPOSED[identityMode]}`);
}
