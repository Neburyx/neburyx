import { describe, expect, it } from 'vitest';
import { addressClass, usableAddresses } from './address.js';

describe.each([
  ['127.0.0.1', 'refused'],
  ['169.254.169.254', 'refused'],
  ['100.100.100.200', 'refused'],
  ['168.63.129.16', 'refused'],
  ['100.64.0.1', 'refused'],
  ['0.0.0.0', 'refused'],
  ['255.255.255.255', 'refused'],
  ['224.0.0.1', 'refused'],
  ['192.0.0.9', 'refused'],
  ['198.18.0.1', 'refused'],
  ['240.0.0.1', 'refused'],
  ['::1', 'refused'],
  ['::', 'refused'],
  ['fe80::1', 'refused'],
  ['fd00:ec2::254', 'refused'],
  ['::ffff:10.0.0.1', 'refused'],
  ['::ffff:8.8.8.8', 'refused'],
  ['::8.8.8.8', 'refused'],
  ['64:ff9b::808:808', 'refused'],
  ['64:ff9b:1::1', 'refused'],
  ['2002:808:808::1', 'refused'],
  ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 'refused'],
  ['2001:db8::1', 'refused'],
  ['3fff::1', 'refused'],
  ['2620:4f:8000::1', 'refused'],
  ['192.175.48.1', 'refused'],
  ['192.31.196.1', 'refused'],
  ['192.52.193.1', 'refused'],
  ['ff02::1', 'refused'],
  ['fec0::1', 'refused'],
  ['not an address', 'refused'],
  ['10.1.2.3', 'private'],
  ['172.16.0.1', 'private'],
  ['172.31.255.254', 'private'],
  ['192.168.1.1', 'private'],
  ['fc00::1', 'private'],
  ['fd12:3456::1', 'private'],
  ['8.8.8.8', 'public'],
  ['203.0.114.1', 'public'],
  ['172.32.0.1', 'public'],
  ['2606:4700::1111', 'public'],
] as const)('the class of %s', (address, expected) => {
  it(`is ${expected}`, () => {
    expect(addressClass(address)).toBe(expected);
  });
});

describe('the addresses a name resolved to', () => {
  it('are usable when all are public', () => {
    expect(usableAddresses(['8.8.8.8', '2606:4700::1111'], false)).toEqual(['8.8.8.8', '2606:4700::1111']);
  });

  it('refuse the whole name when one address is always refused, with or without the flag', () => {
    expect(usableAddresses(['8.8.8.8', '127.0.0.1'], true)).toBeUndefined();
    expect(usableAddresses(['8.8.8.8', '169.254.169.254'], false)).toBeUndefined();
  });

  it('refuse a private address unless the destination sets the flag', () => {
    expect(usableAddresses(['10.0.0.5'], false)).toBeUndefined();
    expect(usableAddresses(['10.0.0.5', '8.8.8.8'], true)).toEqual(['10.0.0.5', '8.8.8.8']);
  });

  it('refuse an empty answer', () => {
    expect(usableAddresses([], true)).toBeUndefined();
  });
});
