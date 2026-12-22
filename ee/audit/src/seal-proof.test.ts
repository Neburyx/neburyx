import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_PUBLIC_KEYS, readPublicKeys, signatureFinding } from './seal-proof.js';
import { soundOf, type StoredSeal } from './seal-chain.js';
import { GENESIS_PREV_SEAL_HASH, sealHash } from './seal-hash.js';
import { AuditVerifyError } from './verify-findings.js';

const pair = () => generateKeyPairSync('ed25519');
const publicPem = (key: ReturnType<typeof pair>['publicKey']): string => key.export({ type: 'spki', format: 'pem' }).toString();

function sealed(signature: Buffer | null): StoredSeal & { readonly sealHash: Buffer } {
  const eventsHash = Buffer.alloc(32, 4);
  const windowStartMicros = 1_772_323_200_000_000n;
  const windowEndMicros = windowStartMicros + 300_000_000n;
  const stored = sealHash({ prevSealHash: GENESIS_PREV_SEAL_HASH, seq: 1n, windowStartMicros, windowEndMicros, eventCount: 0, eventsHash });
  return { seq: 1n, windowStartMicros, windowEndMicros, eventCount: 0, eventsHash, prevSealHash: GENESIS_PREV_SEAL_HASH, sealHash: stored, signature, sealedAtMicros: windowEndMicros + 1n };
}

describe('the public keys of a check', () => {
  it('takes a PEM public key of an Ed25519 key', () => {
    expect(readPublicKeys([publicPem(pair().publicKey)])).toHaveLength(1);
    expect(readPublicKeys([])).toEqual([]);
  });

  it.each([
    ['a private key, from which Node would derive the public key', (): string => pair().privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()],
    ['an RSA public key', (): string => generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString()],
    ['an Ed448 public key', (): string => publicPem(generateKeyPairSync('ed448').publicKey)],
    ['an EC public key', (): string => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'pem' }).toString()],
    ['text that is not a key', (): string => 'not a key'],
    ['a certificate header around a key body', (): string => publicPem(pair().publicKey).replace(/PUBLIC KEY/gu, 'CERTIFICATE')],
    ['an empty file', (): string => ''],
    ['a key with text after it', (): string => `${publicPem(pair().publicKey)}\nmore text`],
  ])('refuses %s with a fixed error', (_name, make) => {
    const error = (() => {
      try {
        readPublicKeys([make()]);
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(AuditVerifyError);
    expect(error).toMatchObject({ code: 'KEY_INVALID' });
  });

  it(`refuses more than ${MAX_PUBLIC_KEYS} keys`, () => {
    const key = publicPem(pair().publicKey);
    expect(() => readPublicKeys(Array.from({ length: MAX_PUBLIC_KEYS + 1 }, () => key))).toThrow(AuditVerifyError);
    expect(readPublicKeys(Array.from({ length: MAX_PUBLIC_KEYS }, () => key))).toHaveLength(MAX_PUBLIC_KEYS);
  });
});

describe('the signature of a seal', () => {
  const first = pair();
  const second = pair();
  const keys = readPublicKeys([publicPem(first.publicKey), publicPem(second.publicKey)]);
  const check = (stored: StoredSeal, given = keys) => {
    const seal = soundOf(stored);
    if (seal === undefined) throw new Error('the fixture seal is not sound');
    return signatureFinding(stored, seal, given).map((finding) => finding.code);
  };
  const signedBy = (key: ReturnType<typeof pair>['privateKey']): Buffer => sign(null, sealed(null).sealHash, key);

  it('is no finding with no keys, whatever the seal carries', () => {
    expect(check(sealed(null), [])).toEqual([]);
  });

  it('is no finding when any one of the keys made it', () => {
    expect(check(sealed(signedBy(first.privateKey)))).toEqual([]);
    expect(check(sealed(signedBy(second.privateKey)))).toEqual([]);
  });

  it('is signature-missing for none, and signature-invalid for another key or changed bytes', () => {
    expect(check(sealed(null))).toEqual(['signature-missing']);
    expect(check(sealed(signedBy(pair().privateKey)))).toEqual(['signature-invalid']);
    const changed = Buffer.from(signedBy(first.privateKey));
    changed[0] = (changed[0] ?? 0) ^ 1;
    expect(check(sealed(changed))).toEqual(['signature-invalid']);
  });

  it('is signature-invalid when only a key that did not sign is given', () => {
    const onlyFirst = readPublicKeys([publicPem(first.publicKey)]);
    expect(check(sealed(signedBy(second.privateKey)), onlyFirst)).toEqual(['signature-invalid']);
  });
});
