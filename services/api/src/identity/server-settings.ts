import { BlockList, isIP } from 'node:net';
import { z } from 'zod';

const LOOPBACK_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const ADDRESS_BITS = { ipv4: 32, ipv6: 128 } as const;

interface PublicAddress {
  /** The scheme, host and port that browsers use, as an `Origin` header spells them. */
  readonly origin: string;
  readonly host: string;
  readonly https: boolean;
}

export interface ServerSettings {
  readonly publicAddress?: PublicAddress;
  readonly isTrustedProxy: (address: string) => boolean;
}

export type ServerSettingsResult = { readonly ok: true; readonly settings: ServerSettings } | { readonly ok: false; readonly keys: readonly string[] };

const schema = z.strictObject({ public_url: z.string().optional(), trusted_proxies: z.array(z.string()).optional() });

function publicAddressOf(value: string): PublicAddress | undefined {
  // a `?` or `#` with nothing after it leaves no query or fragment in the parsed URL
  if (/[?#\s]/.test(value) || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const https = url.protocol === 'https:';
  if (!https && !(url.protocol === 'http:' && LOOPBACK_HTTP_HOSTS.has(url.hostname))) return undefined;
  if (url.username !== '' || url.password !== '' || url.pathname !== '/' || url.hostname === '') return undefined;
  return { origin: url.origin, host: url.host, https };
}

function familyOf(address: string): 'ipv4' | 'ipv6' | undefined {
  if (address.includes('%')) return undefined;
  const version = isIP(address);
  if (version === 0) return undefined;
  return version === 4 ? 'ipv4' : 'ipv6';
}

/** Adds an address or a CIDR range; a range of length 0 would trust every hop, so it is refused. */
function addProxy(list: BlockList, entry: string): boolean {
  const [address = '', prefix, ...rest] = entry.split('/');
  const family = familyOf(address);
  if (family === undefined || rest.length > 0) return false;
  if (prefix === undefined) {
    list.addAddress(address, family);
    return true;
  }
  const bits = /^\d{1,3}$/.test(prefix) ? Number(prefix) : 0;
  if (bits < 1 || bits > ADDRESS_BITS[family]) return false;
  list.addSubnet(address, bits, family);
  return true;
}

/** Whether this is an address or a CIDR range. A range of length 0, every address of its family, is one: in a list of clients it says what it means. */
export const isAddressRange = (entry: string): boolean => {
  const [address = '', prefix, ...rest] = entry.split('/');
  return prefix === '0' && rest.length === 0 ? familyOf(address) !== undefined : addProxy(new BlockList(), entry);
};

/** Reads the `server` block; a failure names the keys and never a value. */
export function parseServerSettings(input: unknown): ServerSettingsResult {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, keys: [...new Set(parsed.error.issues.map((issue) => ['server', ...issue.path.slice(0, 1)].join('.')))] };
  const keys: string[] = [];
  const { public_url: publicUrl, trusted_proxies: proxies = [] } = parsed.data;
  const publicAddress = publicUrl === undefined ? undefined : publicAddressOf(publicUrl);
  if (publicUrl !== undefined && publicAddress === undefined) keys.push('server.public_url');
  const list = new BlockList();
  if (!proxies.every((entry) => addProxy(list, entry))) keys.push('server.trusted_proxies');
  if (keys.length > 0) return { ok: false, keys };
  const isTrustedProxy = (address: string): boolean => {
    const family = familyOf(address);
    return family !== undefined && list.check(address, family);
  };
  return { ok: true, settings: { isTrustedProxy, ...(publicAddress === undefined ? {} : { publicAddress }) } };
}
