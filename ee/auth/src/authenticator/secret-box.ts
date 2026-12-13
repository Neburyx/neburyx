import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES;

/** What a sealed secret is for and whom it belongs to; it opens only for the same, so a copy moved elsewhere is refused. */
export interface SecretContext {
  readonly use: 'credential' | 'enrolment';
  readonly bound: readonly string[];
}

const associatedData = (context: SecretContext): Buffer => Buffer.from(JSON.stringify([context.use, ...context.bound]), 'utf8');

export function sealSecret(key: Buffer, secret: Buffer, context: SecretContext): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(associatedData(context));
  const sealed = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), sealed]);
}

/** Undefined when the bytes were altered, made for another context or sealed with another key. */
export function openSecret(key: Buffer, sealed: Buffer, context: SecretContext): Buffer | undefined {
  if (sealed.length <= HEADER_BYTES || sealed[0] !== VERSION) return undefined;
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 1 + IV_BYTES), { authTagLength: TAG_BYTES });
  decipher.setAAD(associatedData(context));
  decipher.setAuthTag(sealed.subarray(1 + IV_BYTES, HEADER_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(HEADER_BYTES)), decipher.final()]);
  } catch {
    return undefined;
  }
}
