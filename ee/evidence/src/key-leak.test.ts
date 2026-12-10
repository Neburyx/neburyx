import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildPack, PackBuildError } from './build-pack.js';
import { createLocalSigner, PackKeyError } from './signer.js';
import { loadSigningKey, SIGNING_KEY_FILE_VARIABLE } from './signing-key.js';
import { input } from './testing/pack-fixtures.js';

const pair = generateKeyPairSync('ed25519');
const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const body = pem.replace(/-----[A-Z ]+-----|\s/g, '');
const raw = pair.privateKey.export({ type: 'pkcs8', format: 'der' });
const signer = createLocalSigner(pem);
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
/** The canary's PEM with its key bytes altered: still shaped like a key, so it is refused. */
const corrupted = pem.replace(body.slice(20, 30), 'AAAAAAAAAA').replace(/-----END PRIVATE KEY-----/, `${body}\n-----END PRIVATE KEY-----`);

const holdsKey = (bytes: Uint8Array | string): boolean => {
  const buffer = typeof bytes === 'string' ? Buffer.from(bytes) : Buffer.from(bytes);
  return buffer.includes(Buffer.from(body)) || buffer.includes(raw.subarray(raw.length - 32)) || buffer.toString('latin1').includes('PRIVATE KEY');
};

let dir = '';
const refusedFiles = async (): Promise<string[]> => {
  const files: Array<readonly [string, string, number]> = [
    ['group.pem', pem, 0o640],
    ['corrupted.pem', corrupted, 0o600],
    ['ec.pem', `${ec}${body}`, 0o600],
  ];
  const paths: string[] = [];
  for (const [name, text, mode] of files) {
    const path = join(dir, name);
    await writeFile(path, text, { mode });
    await chmod(path, mode);
    paths.push(path);
  }
  return paths;
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'key-leak-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the signing key in the outputs of signing', () => {
  it('is in no file of a built pack and no field of its manifest', async () => {
    const pack = await buildPack(input(), signer);
    expect(holdsKey(Buffer.concat(pack.chunks))).toBe(false);
    expect(holdsKey(JSON.stringify(pack.manifest))).toBe(false);
  });

  it('is in no error of a failed signing', async () => {
    const failing = { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, sign: () => Promise.reject(new Error(`the key ${body} failed`)) };
    const failure = await buildPack(input(), failing).then(() => undefined, (caught: unknown) => caught);
    if (!(failure instanceof PackBuildError)) throw new Error('the build did not refuse');
    expect(holdsKey(`${failure.message}${failure.stack ?? ''}`)).toBe(false);
  });

  it('is in no error of a key text that is refused', () => {
    const refusal = (): unknown => {
      try {
        createLocalSigner(corrupted);
      } catch (error) {
        return error;
      }
      return undefined;
    };
    const error = refusal();
    if (!(error instanceof PackKeyError)) throw new Error('the corrupted key was not refused');
    expect(holdsKey(`${error.message}${error.stack ?? ''}`)).toBe(false);
  });

  it('is in no sentence of a refused key file', async () => {
    for (const path of await refusedFiles()) {
      const result = await loadSigningKey({ [SIGNING_KEY_FILE_VARIABLE]: path });
      if (result.state !== 'refused') throw new Error('the key file was not refused');
      expect(result.problems.some(holdsKey)).toBe(false);
    }
  });

  it('writes nothing to the console or the output streams', async () => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(process.stdout, 'write'), vi.spyOn(process.stderr, 'write')];
    await buildPack(input(), signer);
    await buildPack(input(), { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, sign: () => Promise.reject(new Error('no')) }).catch(() => undefined);
    expect(() => createLocalSigner('junk')).toThrow(PackKeyError);
    for (const path of await refusedFiles()) await loadSigningKey({ [SIGNING_KEY_FILE_VARIABLE]: path });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('has no member that returns the private key, and serializes to its key id and its public key only', () => {
    expect(Object.keys(signer).sort()).toEqual(['keyId', 'publicKeyPem', 'sign']);
    expect(JSON.parse(JSON.stringify(signer))).toEqual({ keyId: signer.keyId, publicKeyPem: signer.publicKeyPem });
    expect(signer.publicKeyPem).toContain('BEGIN PUBLIC KEY');
    expect(JSON.stringify(signer)).not.toContain('PRIVATE');
  });
});
