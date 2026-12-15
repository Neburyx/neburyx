import { describe, expect, it } from 'vitest';
import { createAllowlist } from './allowlist.js';

describe('the addresses the break-glass sign-in is open to', () => {
  it.each([
    ['0.0.0.0/0', ['192.0.2.1', '::ffff:192.0.2.1'], ['2001:db8::1']],
    ['::/0', ['2001:db8::1'], ['192.0.2.1', '::ffff:192.0.2.1', '::ffff:c000:201']],
    ['10.0.0.0/8', ['10.200.0.1', '::ffff:10.0.0.1', '::ffff:a00:1'], ['11.0.0.1', '2001:db8::1']],
    ['2001:db8::7', ['2001:db8::7'], ['2001:db8::8', '10.0.0.1']],
    ['192.0.2.7', ['192.0.2.7', '::ffff:192.0.2.7', '::ffff:c000:207', '0:0:0:0:0:ffff:192.0.2.7'], ['192.0.2.8', '::ffff:192.0.2.8']],
    ['::ffff:192.0.2.7', ['192.0.2.7', '::ffff:192.0.2.7', '::ffff:c000:207'], ['192.0.2.8', '::ffff:192.0.2.8', '2001:db8::1']],
    ['::ffff:10.0.0.0/104', ['10.200.0.1', '::ffff:10.0.0.1'], ['11.0.0.1', '::ffff:11.0.0.1', '2001:db8::1']],
    ['::ffff:0:0/96', ['0.0.0.0', '203.0.113.5', '::ffff:203.0.113.5'], ['2001:db8::1']],
  ])('%s admits what is in it and nothing of the other family', (entry, inside, outside) => {
    const allows = createAllowlist([entry]);

    expect([inside.map(allows), outside.map(allows)]).toEqual([inside.map(() => true), outside.map(() => false)]);
  });
});
