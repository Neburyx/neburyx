import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IdentityMode } from '@neburyx/contracts';

/**
 * The entry page of a deployment where people sign in, which says so, and nothing else about the deployment or a person: the web app reads it before it
 * sends anything, and keeps everything else back until it knows who is there. Where nobody signs in there is no such page, and the built file is served.
 */
export function entryPageOf(webRoot: string, mode: IdentityMode): string | undefined {
  if (mode === 'none') return undefined;
  const page = readFileSync(join(webRoot, 'index.html'), 'utf8');
  const tagged = page.replace('</head>', `<meta name="neburyx-identity" content="${mode}" /></head>`);
  if (tagged === page) throw new Error('the entry page of the web build has no head to write the identity mode into');
  return tagged;
}
