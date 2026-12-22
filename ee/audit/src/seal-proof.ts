import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { windowOf, type SoundSeal, type StoredSeal } from './seal-chain.js';
import { AuditVerifyError, type Finding } from './verify-findings.js';

export const MAX_PUBLIC_KEYS = 16;

const PUBLIC_KEY_PEM = /^\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/u;

/**
 * The keys given, parsed once before any seal is read. Only a `PUBLIC KEY` PEM of an Ed25519 key is taken: Node would also derive a public key from a private key or read one out of a certificate, and a file of either is not what the option names.
 */
export function readPublicKeys(pems: readonly string[]): readonly KeyObject[] {
  if (pems.length > MAX_PUBLIC_KEYS) throw new AuditVerifyError('KEY_INVALID');
  return pems.map((pem) => {
    try {
      const key = PUBLIC_KEY_PEM.test(pem) ? createPublicKey(pem) : undefined;
      if (key?.type === 'public' && key.asymmetricKeyType === 'ed25519') return key;
    } catch {
      // the same fixed error below
    }
    throw new AuditVerifyError('KEY_INVALID');
  });
}

/** With keys given, a seal must carry a signature that one of them made over its hash. */
export function signatureFinding(stored: StoredSeal, seal: SoundSeal, keys: readonly KeyObject[]): readonly Finding[] {
  if (keys.length === 0) return [];
  const { signature } = seal;
  if (signature === null) return [windowOf(stored, 'signature-missing')];
  return keys.some((key) => verify(null, seal.sealHash, key, signature)) ? [] : [windowOf(stored, 'signature-invalid')];
}
