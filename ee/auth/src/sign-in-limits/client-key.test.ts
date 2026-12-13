import { describe, expect, it } from 'vitest';
import { clientKeyOf } from './client-key.js';

describe('what a client is counted as', () => {
  it('is its IPv4 address, however that is written', () => {
    for (const written of ['192.0.2.7', '::ffff:192.0.2.7', '::ffff:c000:207', '0:0:0:0:0:FFFF:192.0.2.7']) expect(clientKeyOf(written), written).toBe('192.0.2.7');
  });

  it('is the /64 of any other IPv6 address', () => {
    const same = ['2001:db8:1:2::1', '2001:DB8:1:2:ffff:ffff:ffff:ffff', '2001:0db8:0001:0002:0000:0000:0000:0009', '2001:db8:1:2::192.0.2.1'];
    for (const written of same) expect(clientKeyOf(written), written).toBe('2001:db8:1:2/64');
    expect(clientKeyOf('2001:db8:1:3::1')).toBe('2001:db8:1:3/64');
    expect(clientKeyOf('::1')).toBe('0:0:0:0/64');
    expect(clientKeyOf('fe80::1%en0')).toBe('fe80:0:0:0/64');
  });

  it('is one shared count where there is no usable address', () => {
    for (const written of [undefined, '', 'unknown', '192.0.2', 'host.example']) expect(clientKeyOf(written), String(written)).toBe('unknown');
  });
});
