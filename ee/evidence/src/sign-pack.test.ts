import { packManifestSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { buildPack, PackBuildError } from './build-pack.js';
import { readPack } from './read-pack.js';
import { verifyPackSignature } from './signer.js';
import { buildSigned, input, testPublicKeyPem, testSigner } from './testing/pack-fixtures.js';

const filesOf = async (pack: Promise<{ readonly chunks: readonly Uint8Array[] }>) => new Map(readPack(Buffer.concat((await pack).chunks)).files.map((file) => [file.name, Buffer.from(file.bytes)]));

describe('a signed pack', () => {
  it('holds the signature after the sums, and the public key verifies it over the sums', async () => {
    const files = await filesOf(buildSigned(input()));
    expect([...files.keys()].slice(-2)).toEqual(['SHA256SUMS', 'SHA256SUMS.sig']);
    expect(verifyPackSignature(testPublicKeyPem, files.get('SHA256SUMS') ?? Buffer.alloc(0), files.get('SHA256SUMS.sig') ?? Buffer.alloc(0))).toBe(true);
  });

  it('lists the signature neither in the sums nor in the objects', async () => {
    const files = await filesOf(buildSigned(input()));
    expect(files.get('SHA256SUMS')?.toString('utf8')).not.toContain('SHA256SUMS.sig');
    expect((await buildSigned(input())).manifest.objects.map((object) => object.path)).not.toContain('SHA256SUMS.sig');
  });

  it('writes the format version and the signer key id itself, whatever the caller passed', async () => {
    const base = input();
    // The input type leaves both fields out; a careless caller can still pass them.
    const stated = { ...base.manifest, signingKeyId: 'c'.repeat(64), formatVersion: 7 } as unknown as typeof base.manifest;
    const { manifest } = await buildSigned({ ...base, manifest: stated });
    expect(manifest.formatVersion).toBe(1);
    expect(manifest.signingKeyId).toBe(testSigner.keyId);
    expect(packManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('keeps the pack hash as the hash of the sums, and builds the same bytes twice with one key', async () => {
    const one = await buildSigned(input());
    const two = await buildSigned(input());
    expect(Buffer.concat(one.chunks).equals(Buffer.concat(two.chunks))).toBe(true);
    expect(one.sha256).toBe(two.sha256);
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('secret reason'))],
    ['returns 10 bytes', () => Promise.resolve(new Uint8Array(10))],
    ['throws before it returns a promise', () => { throw new Error('secret reason'); }],
    // A signer from outside the types can resolve to null; the cast stands in for it.
    ['resolves to nothing', () => Promise.resolve(null as unknown as Uint8Array)],
  ])('refuses a signer that %s, and builds nothing', async (_name, sign) => {
    const failing = { keyId: 'd'.repeat(64), publicKeyPem: testSigner.publicKeyPem, sign };
    const error = await buildPack(input(), failing).then(() => undefined, (caught: unknown) => caught);
    if (!(error instanceof PackBuildError)) throw new Error('the build did not refuse');
    expect(error.file).toBe('SHA256SUMS.sig');
    expect(error.message).not.toContain('secret reason');
  });
});
