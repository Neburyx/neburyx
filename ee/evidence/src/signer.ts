import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

/** Signs bytes on behalf of one key. The key itself never leaves the signer. */
export interface PackSigner {
  /** The SHA-256, in hex, of the DER encoding of the public key (SPKI). */
  readonly keyId: string;
  /** The public key, as the PEM text a verifier takes: what a pack signed by this key is checked against. */
  readonly publicKeyPem: string;
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

export const SIGNATURE_LENGTH = 64;

/** A key text that cannot make a signer; the message holds no part of the text. */
export class PackKeyError extends Error {
  constructor(readonly code: 'not-a-key' | 'wrong-type', kind: 'private' | 'public' = 'private') {
    super(code === 'not-a-key' ? `the text is not a PEM ${kind} key` : 'the key is not an Ed25519 key');
    this.name = 'PackKeyError';
  }
}

export function createLocalSigner(privateKeyPem: string): PackSigner {
  let key;
  try {
    key = createPrivateKey({ key: privateKeyPem, format: 'pem' });
  } catch {
    throw new PackKeyError('not-a-key');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new PackKeyError('wrong-type');
  const keyId = createHash('sha256').update(createPublicKey(key).export({ type: 'spki', format: 'der' })).digest('hex');
  const publicKeyPem = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString();
  return { keyId, publicKeyPem, sign: (bytes) => Promise.resolve(sign(null, bytes, key)) };
}

/** True only when `signature` is this key's Ed25519 signature over exactly these bytes; any other input, a malformed key included, is false. */
export function verifyPackSignature(publicKeyPem: string, bytes: Uint8Array, signature: Uint8Array): boolean {
  if (signature.byteLength !== SIGNATURE_LENGTH) return false;
  try {
    const key = createPublicKey(publicKeyPem);
    return key.asymmetricKeyType === 'ed25519' && verify(null, bytes, key, signature);
  } catch {
    return false;
  }
}
