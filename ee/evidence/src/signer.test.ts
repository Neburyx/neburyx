import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createLocalSigner, PackKeyError, verifyPackSignature } from './signer.js';
import { testPrivateKeyPem, testPublicKeyPem, testSigner } from './testing/pack-fixtures.js';

const bytes = Buffer.from('the checksums');
const otherPublic = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();

describe('the local signer', () => {
  it('has the hash of the public key as its key id and signs 64 bytes', async () => {
    const der = Buffer.from(testPublicKeyPem.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64');
    expect(testSigner.keyId).toBe(createHash('sha256').update(der).digest('hex'));
    expect((await testSigner.sign(bytes)).byteLength).toBe(64);
  });

  it('holds the public key as the PEM text a verifier takes, and never the private key', () => {
    expect(testSigner.publicKeyPem).toBe(testPublicKeyPem);
    expect(testSigner.publicKeyPem).not.toContain('PRIVATE');
    expect(JSON.stringify(testSigner)).not.toContain(testPrivateKeyPem.trim().split('\n')[1] ?? 'x');
  });

  it('signs the same bytes to the same signature, and the public key verifies it', async () => {
    const one = await testSigner.sign(bytes);
    const two = await testSigner.sign(bytes);
    expect(Buffer.from(one).equals(Buffer.from(two))).toBe(true);
    expect(verifyPackSignature(testPublicKeyPem, bytes, one)).toBe(true);
  });

  it.each([
    ['text that is not a PEM key', 'not-a-key', 'junk'],
    ['a PEM that is not a key', 'not-a-key', '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n'],
    ['a key of another type', 'wrong-type', generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()],
  ])('refuses %s with a message that holds none of it', (_name, code, text) => {
    try {
      createLocalSigner(text);
      expect.unreachable('a key was accepted');
    } catch (error) {
      if (!(error instanceof PackKeyError)) throw error;
      expect(error.code).toBe(code);
      expect(error.message).not.toContain('junk');
      expect(error.message).not.toContain('BEGIN');
    }
  });
});

describe('checking a signature', () => {
  it('is false for another public key', async () => {
    expect(verifyPackSignature(otherPublic, bytes, await testSigner.sign(bytes))).toBe(false);
  });

  it('is false for changed bytes and for a changed signature byte', async () => {
    const signature = Buffer.from(await testSigner.sign(bytes));
    expect(verifyPackSignature(testPublicKeyPem, Buffer.from('the checksum'), signature)).toBe(false);
    signature[0] = (signature[0] ?? 0) ^ 1;
    expect(verifyPackSignature(testPublicKeyPem, bytes, signature)).toBe(false);
  });

  it('is false for a 64-byte signature of a key that is not Ed25519', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 512 });
    const signature = sign(null, bytes, rsa.privateKey);
    expect(signature.byteLength).toBe(64);
    expect(verifyPackSignature(rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString(), bytes, signature)).toBe(false);
  });

  it('is false, and never throws, for a short signature and for a bad public key', async () => {
    expect(verifyPackSignature(testPublicKeyPem, bytes, Buffer.alloc(10))).toBe(false);
    expect(verifyPackSignature('not a key', bytes, await testSigner.sign(bytes))).toBe(false);
    expect(testPrivateKeyPem).toContain('PRIVATE');
  });
});
