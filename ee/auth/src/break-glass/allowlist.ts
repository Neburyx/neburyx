import { BlockList, isIP } from 'node:net';

const familyOf = (address: string): 'ipv4' | 'ipv6' => (isIP(address) === 4 ? 'ipv4' : 'ipv6');

/** `::ffff:a.b.c.d` is how a socket that takes both families writes an IPv4 client. */
const MAPPED_BITS = 96;
const mapped = new BlockList();
mapped.addSubnet('::ffff:0:0', MAPPED_BITS, 'ipv6');

/** The IPv4 address that a mapped one stands for, in whichever way it is written, or undefined. */
function unmapped(address: string): string | undefined {
  if (isIP(address) !== 6 || !mapped.check(address, 'ipv6')) return undefined;
  // the parsed form writes the last 32 bits as two groups of hexadecimal digits
  const [high = 0, low = 0] = new URL(`http://[${address}]`).hostname.slice(1, -1).split(':').slice(-2).map((group) => Number.parseInt(group || '0', 16));
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

/** Whether a request from this address may reach the break-glass sign-in. An address that cannot be told is refused; with no list every other one is admitted. The entries are the ones the mapping file was accepted with. */
export function createAllowlist(entries: readonly string[] | undefined): (clientAddress: string | undefined) => boolean {
  // a list for each family: in one list every IPv6 range of length 0 would hold the IPv4 addresses too
  const lists = { ipv4: new BlockList(), ipv6: new BlockList() };
  for (const entry of entries ?? []) {
    const [written = '', length] = entry.split('/');
    const prefix = length === undefined ? undefined : Number(length);
    // a range of mapped addresses alone is the range of the IPv4 addresses they stand for
    const ipv4 = prefix === undefined || prefix >= MAPPED_BITS ? unmapped(written) : undefined;
    const address = ipv4 ?? written;
    const family = familyOf(address);
    if (prefix === undefined) lists[family].addAddress(address, family);
    else lists[family].addSubnet(address, ipv4 === undefined ? prefix : prefix - MAPPED_BITS, family);
  }
  return (clientAddress) => {
    if (clientAddress === undefined || isIP(clientAddress) === 0) return false;
    if (entries === undefined) return true;
    const address = unmapped(clientAddress) ?? clientAddress;
    const family = familyOf(address);
    return lists[family].check(address, family);
  };
}
