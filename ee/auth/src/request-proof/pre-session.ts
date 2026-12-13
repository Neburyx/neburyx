import { createHmac, randomBytes } from 'node:crypto';
import { sameText } from './proof.js';

const LIFETIME_MS = 60 * 60_000;
const NONCE_BYTES = 16;
const KEY_BYTES = 32;
const FORM = /^([A-Za-z0-9_-]{22})\.(\d{1,16})\.([A-Za-z0-9_-]{43})$/;

export interface PreSessionValues {
  issue(): string;
  /** Whether this process made the value, unaltered, less than an hour ago. */
  isValid(value: string): boolean;
}

/** The key lives as long as the process: a restart ends every value, as it ends the sign-ins in progress. */
export function createPreSessionValues(now: () => Date = () => new Date(), key: Buffer = randomBytes(KEY_BYTES)): PreSessionValues {
  const macOf = (text: string): string => createHmac('sha256', key).update(text).digest('base64url');
  return {
    issue() {
      const text = `${randomBytes(NONCE_BYTES).toString('base64url')}.${now().getTime()}`;
      return `${text}.${macOf(text)}`;
    },
    isValid(value) {
      const match = FORM.exec(value);
      if (match === null) return false;
      const [, nonce = '', issuedAt = '', mac = ''] = match;
      if (!sameText(mac, macOf(`${nonce}.${issuedAt}`))) return false;
      const age = now().getTime() - Number(issuedAt);
      return age >= 0 && age < LIFETIME_MS;
    },
  };
}
