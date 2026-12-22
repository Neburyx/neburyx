import { readPublicKeys } from './seal-proof.js';
import { microsOfTimeForm } from './time-forms.js';

const EARLIER_KEYS_SETTING = 'NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES';
const SIGNED_FROM_SETTING = 'NEBURYX_AUDIT_SIGNED_FROM';
/** With the current key these are the 16 keys a check takes. */
const MAX_EARLIER_KEYS = 15;

/** What the settings say about the signatures of old seals: earlier public keys as PEM, and the start of the first day on which every seal is signed. */
export interface SignatureSettings {
  readonly earlierKeys: readonly string[];
  readonly signedFromMicros?: bigint;
}

export type LoadedSignatureSettings = { readonly ok: true; readonly value: SignatureSettings } | { readonly ok: false; readonly problems: readonly string[] };

/** The start of the day in microseconds; `undefined` for text that is no date of the years 0001 to 9999 or a day after today, both in UTC. */
function signingDate(value: string, now: Date): bigint | undefined {
  // the day form only: the parser also takes an instant
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value > now.toISOString().slice(0, 10)) return undefined;
  return microsOfTimeForm(value);
}

async function earlierKey(path: string, read: (path: string) => Promise<Uint8Array>): Promise<string | undefined> {
  if (!path.startsWith('/')) return undefined;
  try {
    const pem = Buffer.from(await read(path)).toString('utf8');
    readPublicKeys([pem]);
    return pem;
  } catch {
    return undefined;
  }
}

/** Reads both settings; a problem names the setting and, for a key file, its place in the list, never a path or anything of a file. */
export async function loadSignatureSettings(env: Readonly<Record<string, string | undefined>>, read: (path: string) => Promise<Uint8Array>, now: Date): Promise<LoadedSignatureSettings> {
  const problems: string[] = [];
  const listed = env[EARLIER_KEYS_SETTING];
  const paths = listed === undefined || listed === '' ? [] : listed.split(',').map((path) => path.trim());
  const earlierKeys: string[] = [];
  if (paths.length > MAX_EARLIER_KEYS) {
    problems.push(`${EARLIER_KEYS_SETTING}: names more than ${MAX_EARLIER_KEYS} files`);
  } else {
    for (const [index, path] of paths.entries()) {
      const pem = await earlierKey(path, read);
      if (pem === undefined) problems.push(`${EARLIER_KEYS_SETTING}: file ${index + 1} is not an Ed25519 public key in PEM form that can be read by an absolute path`);
      else earlierKeys.push(pem);
    }
  }
  const text = env[SIGNED_FROM_SETTING];
  const signedFromMicros = text === undefined || text === '' ? undefined : signingDate(text, now);
  if (text !== undefined && text !== '' && signedFromMicros === undefined) problems.push(`${SIGNED_FROM_SETTING}: must be a date as YYYY-MM-DD, in UTC, that is not after today`);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, value: { earlierKeys, ...(signedFromMicros === undefined ? {} : { signedFromMicros }) } };
}
