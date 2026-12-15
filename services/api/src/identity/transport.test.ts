import { describe, expect, it } from 'vitest';
import { parseServerSettings, type ServerSettings } from './server-settings.js';
import { listenerFits, transportOf, type ConnectionFacts } from './transport.js';

const PROXY = '10.0.0.1';
const INNER = '10.0.0.2';
const STRANGER = '203.0.113.9';
const PERSON = '198.51.100.4';

const settingsOf = (input: unknown): ServerSettings => {
  const result = parseServerSettings(input);
  if (!result.ok) throw new Error('the test settings are invalid');
  return result.settings;
};

const HTTPS = settingsOf({ public_url: 'https://nbx.example.test', trusted_proxies: ['10.0.0.0/24'] });
const LOOPBACK = settingsOf({ public_url: 'http://localhost:8080' });

const facts = (over: Partial<ConnectionFacts> = {}): ConnectionFacts => ({ peerAddress: PROXY, tls: false, host: 'nbx.example.test', forwardedProto: 'https', forwardedFor: PERSON, ...over });

describe('whether a request is secure', () => {
  it('believes a trusted proxy that says https', () => {
    expect(transportOf(facts(), HTTPS).acceptable).toBe(true);
    expect(transportOf(facts({ peerAddress: `::ffff:${PROXY}` }), HTTPS).acceptable).toBe(true);
  });

  it.each([
    ['says http', 'http'],
    ['says nothing', undefined],
    ['sends a list', 'https, http'],
    ['sends it twice', 'https, https'],
    ['sends an array', ['https']],
    ['says HTTPS in another case', 'HTTPS'],
  ] as const)('refuses a trusted proxy that %s, even over a TLS connection', (_, forwardedProto) => {
    expect(transportOf(facts({ forwardedProto }), HTTPS).acceptable).toBe(false);
    expect(transportOf(facts({ forwardedProto, tls: true }), HTTPS).acceptable).toBe(false);
  });

  it('takes no word from any other address: only its own TLS counts', () => {
    expect(transportOf(facts({ peerAddress: STRANGER }), HTTPS).acceptable).toBe(false);
    expect(transportOf(facts({ peerAddress: undefined }), HTTPS).acceptable).toBe(false);
    expect(transportOf(facts({ peerAddress: STRANGER, tls: true, forwardedProto: 'http' }), HTTPS).acceptable).toBe(true);
  });

  it('asks for the configured host, not for TLS, over loopback http', () => {
    const local = facts({ peerAddress: '172.18.0.1', forwardedProto: undefined, host: 'localhost:8080' });

    expect(transportOf(local, LOOPBACK).acceptable).toBe(true);
    for (const host of ['localhost', 'localhost:9090', '192.168.1.20:8080', '127.0.0.1:8080', 'localhost.example.test:8080', undefined]) {
      expect(transportOf({ ...local, host }, LOOPBACK).acceptable).toBe(false);
    }
  });

  it('accepts nothing without a public address', () => {
    expect(transportOf(facts({ tls: true }), settingsOf({})).acceptable).toBe(false);
  });
});

describe('the client address', () => {
  const addressOf = (over: Partial<ConnectionFacts>) => transportOf(facts(over), HTTPS).clientAddress;

  it('is the connecting address unless that is a trusted proxy that names another', () => {
    expect(addressOf({ peerAddress: STRANGER, forwardedFor: PERSON })).toBe(STRANGER);
    expect(addressOf({ forwardedFor: undefined })).toBe(PROXY);
    expect(addressOf({ forwardedFor: PERSON })).toBe(PERSON);
  });

  it('walks back through trusted hops and stops at the first untrusted one', () => {
    expect(addressOf({ forwardedFor: `${PERSON}, ${INNER}` })).toBe(PERSON);
    expect(addressOf({ forwardedFor: `192.0.2.1, ${STRANGER}, ${INNER}` })).toBe(STRANGER);
    expect(addressOf({ forwardedFor: [PERSON, INNER] })).toBe(PERSON);
    expect(addressOf({ forwardedFor: INNER })).toBe(INNER);
  });

  it.each(['unknown', '', `${PERSON}:443`, `${PERSON}, nonsense`, `${PERSON},`])('is unknown when a trusted hop wrote %j', (forwardedFor) => {
    expect(addressOf({ forwardedFor })).toBeUndefined();
  });

  it('ignores what lies beyond an untrusted hop, whatever it is', () => {
    expect(addressOf({ forwardedFor: `nonsense, ${STRANGER}` })).toBe(STRANGER);
  });
});

describe('the listener of a cleartext installation', () => {
  it('must be loopback where the app can see it', () => {
    expect(listenerFits(LOOPBACK, { loopback: true, inContainer: false })).toBe(true);
    expect(listenerFits(LOOPBACK, { loopback: false, inContainer: false })).toBe(false);
    expect(listenerFits(LOOPBACK, { loopback: false, inContainer: true })).toBe(true);
    expect(listenerFits(HTTPS, { loopback: false, inContainer: false })).toBe(true);
  });
});

describe('a client address with a zone', () => {
  it.each([
    ['of the socket', { peerAddress: 'fe80::1%en0' }],
    ['named by a trusted proxy', { peerAddress: PROXY, forwardedFor: 'fe80::1%en0' }],
  ])('%s loses it', (_what, over) => {
    expect(transportOf(facts(over), HTTPS).clientAddress).toBe('fe80::1');
  });
});

describe('a hop with a zone', () => {
  it('is matched as the trusted address it is, and the walk goes on', () => {
    expect(transportOf(facts({ peerAddress: `::ffff:${PROXY}`, forwardedFor: `203.0.113.24, ::ffff:${PROXY}%eth0` }), HTTPS).clientAddress).toBe('203.0.113.24');
  });
});
