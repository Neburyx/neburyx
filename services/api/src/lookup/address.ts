import { BlockList, isIP } from 'node:net';

export type AddressClass = 'public' | 'private' | 'refused';

type Range = readonly [address: string, prefix: number];

/** Never reachable, whatever a destination sets: loopback, link-local, the metadata addresses, shared address space, and every address of the special-purpose registries that is not a private range. */
const REFUSED_V4: readonly Range[] = [
  ['0.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
/** The metadata addresses that are not inside a range above, kept here and nowhere else. */
const METADATA_V4: readonly string[] = ['168.63.129.16'];
const METADATA_V6: readonly string[] = ['fd00:ec2::254'];
const PRIVATE_V4: readonly Range[] = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
];
/** Every IPv6 form that embeds an IPv4 address is refused outright (mapped, compatible, NAT64, 6to4, Teredo), with loopback, link-local, multicast, documentation and the other special ranges. */
const REFUSED_V6: readonly Range[] = [
  ['::', 96],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2620:4f:8000::', 48],
  ['3fff::', 20],
  ['2002::', 16],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
];
const GLOBAL_V6: Range = ['2000::', 3];
const PRIVATE_V6: Range = ['fc00::', 7];

function listOf(family: 'ipv4' | 'ipv6', ranges: readonly Range[], singles: readonly string[] = []): BlockList {
  const list = new BlockList();
  for (const [address, prefix] of ranges) list.addSubnet(address, prefix, family);
  for (const address of singles) list.addAddress(address, family);
  return list;
}

const refusedV4 = listOf('ipv4', REFUSED_V4, METADATA_V4);
const privateV4 = listOf('ipv4', PRIVATE_V4);
const refusedV6 = listOf('ipv6', REFUSED_V6, METADATA_V6);
const globalV6 = listOf('ipv6', [GLOBAL_V6]);
const privateV6 = listOf('ipv6', [PRIVATE_V6]);

/** What an address is for the lookup transport: `refused` always, `private` only with the destination's own flag, `public` otherwise. A text that is not an address is `refused`. */
export function addressClass(address: string): AddressClass {
  const family = isIP(address);
  if (family === 4) {
    if (refusedV4.check(address, 'ipv4')) return 'refused';
    return privateV4.check(address, 'ipv4') ? 'private' : 'public';
  }
  if (family === 6) {
    if (refusedV6.check(address, 'ipv6')) return 'refused';
    if (privateV6.check(address, 'ipv6')) return 'private';
    return globalV6.check(address, 'ipv6') ? 'public' : 'refused';
  }
  return 'refused';
}

/** The classes of every address a name resolved to, reduced to what a destination may use: refused when any address is always refused, private only when every address is public or private and the flag allows it. */
export function usableAddresses(addresses: readonly string[], allowPrivateAddress: boolean): readonly string[] | undefined {
  if (addresses.length === 0) return undefined;
  const classes = addresses.map(addressClass);
  if (classes.includes('refused')) return undefined;
  if (!allowPrivateAddress && classes.includes('private')) return undefined;
  return addresses;
}
