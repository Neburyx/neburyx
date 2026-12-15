import { isIP } from 'node:net';
import type { ServerSettings } from './server-settings.js';

export interface ConnectionFacts {
  /** The address at the other end of the socket. */
  readonly peerAddress: string | undefined;
  /** Whether the socket itself is TLS. */
  readonly tls: boolean;
  readonly host: string | undefined;
  readonly forwardedProto: string | readonly string[] | undefined;
  readonly forwardedFor: string | readonly string[] | undefined;
}

export interface Transport {
  /** Whether the request may carry or be given a session cookie. */
  readonly acceptable: boolean;
  /** Undefined when a trusted proxy did not say who it was. */
  readonly clientAddress: string | undefined;
}

/** The address of the person's machine, believing `X-Forwarded-For` only as far as the hops that wrote it are trusted. */
/** A zone id (`fe80::1%eth0`) names an interface of the machine that saw the address, and nothing that stores an address takes one. */
const unzoned = (address: string | undefined): string | undefined => address?.split('%', 1)[0];

function clientAddressOf(facts: ConnectionFacts, settings: ServerSettings): string | undefined {
  const { peerAddress, forwardedFor } = facts;
  if (peerAddress === undefined || forwardedFor === undefined || !settings.isTrustedProxy(peerAddress)) return peerAddress;
  const hops = (typeof forwardedFor === 'string' ? forwardedFor : forwardedFor.join(',')).split(',');
  let address = peerAddress;
  for (let index = hops.length - 1; index >= 0 && settings.isTrustedProxy(address); index -= 1) {
    const hop = (hops[index] ?? '').trim();
    if (isIP(hop) === 0) return undefined;
    address = unzoned(hop) ?? hop;
  }
  return address;
}

function isAcceptable(facts: ConnectionFacts, settings: ServerSettings): boolean {
  const address = settings.publicAddress;
  if (address === undefined) return false;
  // over loopback http there is no TLS to ask for; the name the browser used must be the configured one
  if (!address.https) return facts.host?.toLowerCase() === address.host;
  // behind a trusted proxy its word is what counts: its own connection being TLS says nothing of the browser's
  if (facts.peerAddress !== undefined && settings.isTrustedProxy(facts.peerAddress)) return facts.forwardedProto === 'https';
  return facts.tls;
}

export function transportOf(facts: ConnectionFacts, settings: ServerSettings): Transport {
  // one reading of the address for trust, for limits and for records
  const peer = { ...facts, peerAddress: unzoned(facts.peerAddress) };
  return { acceptable: isAcceptable(peer, settings), clientAddress: clientAddressOf(peer, settings) };
}

/** Cleartext identity is for this machine only. In a container the port mapping cannot be seen, so the listener is not judged there. */
export function listenerFits(settings: ServerSettings, listener: { readonly loopback: boolean; readonly inContainer: boolean }): boolean {
  return settings.publicAddress === undefined || settings.publicAddress.https || listener.inContainer || listener.loopback;
}
