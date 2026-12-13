import { describe, expect, it } from 'vitest';
import { parseServerSettings } from './server-settings.js';

const addressOf = (url: string) => {
  const result = parseServerSettings({ public_url: url });
  return result.ok ? result.settings.publicAddress : result.keys;
};

const trusting = (...proxies: string[]) => {
  const result = parseServerSettings({ trusted_proxies: proxies });
  if (!result.ok) throw new Error('the test proxies are invalid');
  return result.settings.isTrustedProxy;
};

describe('server.public_url', () => {
  it.each([
    ['https://nbx.example.test', 'https://nbx.example.test', 'nbx.example.test', true],
    ['https://NBX.example.test:443/', 'https://nbx.example.test', 'nbx.example.test', true],
    ['https://nbx.example.test:8443', 'https://nbx.example.test:8443', 'nbx.example.test:8443', true],
    ['http://localhost:8080', 'http://localhost:8080', 'localhost:8080', false],
    ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080', '127.0.0.1:8080', false],
    ['http://[::1]:8080', 'http://[::1]:8080', '[::1]:8080', false],
  ])('keeps the origin of %s', (url, origin, host, https) => {
    expect(addressOf(url)).toEqual({ origin, host, https });
  });

  it.each([
    'http://nbx.example.test',
    'http://10.0.0.5:8080',
    'http://127.0.0.1.example.test',
    'https://user@nbx.example.test',
    'https://user:pw@nbx.example.test',
    'https://nbx.example.test/app',
    'https://nbx.example.test/?a=1',
    'https://nbx.example.test?',
    'https://nbx.example.test#',
    ' https://nbx.example.test',
    'ftp://nbx.example.test',
    'nbx.example.test',
    '',
  ])('refuses %j, naming the key only', (url) => {
    expect(addressOf(url)).toEqual(['server.public_url']);
  });
});

describe('server.trusted_proxies', () => {
  it('trusts nothing when absent', () => {
    expect(trusting()('127.0.0.1')).toBe(false);
  });

  it('matches addresses and ranges, a mapped IPv4 address as its IPv4 one', () => {
    const trusted = trusting('10.1.0.0/16', '192.0.2.7', 'fd00::/8', '2001:db8::1');

    for (const address of ['10.1.200.3', '192.0.2.7', '::ffff:10.1.0.1', 'fd12::9', '2001:db8::1']) expect(trusted(address)).toBe(true);
    for (const address of ['10.2.0.1', '192.0.2.8', '::ffff:10.2.0.1', '2001:db8::2', 'localhost', '10.1.0.1%eth0', '']) expect(trusted(address)).toBe(false);
  });

  it.each(['0.0.0.0/0', '::/0', '10.0.0.0/33', 'fd00::/129', '10.0.0.0/8/8', '10.0.0.0/', '10.0.0.0/-1', 'proxy.internal', '10.0.0.1:80', 'fe80::1%eth0', ''])('refuses %j', (entry) => {
    expect(parseServerSettings({ trusted_proxies: [entry] })).toEqual({ ok: false, keys: ['server.trusted_proxies'] });
  });

  it('refuses an unknown key and a value of another type', () => {
    expect(parseServerSettings({ trusted_proxy: [] })).toEqual({ ok: false, keys: ['server'] });
    expect(parseServerSettings({ trusted_proxies: '10.0.0.0/8' })).toEqual({ ok: false, keys: ['server.trusted_proxies'] });
    expect(parseServerSettings({ public_url: 1 })).toEqual({ ok: false, keys: ['server.public_url'] });
  });
});
