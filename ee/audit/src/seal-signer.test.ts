import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EVIDENCE_SETTING_NAMES } from '@neburyx/contracts';
import { verifyPackSignature } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSealSigning } from './seal-signer.js';

const KEY_FILE = EVIDENCE_SETTING_NAMES.signingKeyFile;
const pair = generateKeyPairSync('ed25519');
const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const body = pem.replace(/-----[A-Z ]+-----|\s/g, '');

let folder = '';

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'seal-signer-'));
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function keyFile(name: string, text: string, mode: number): Promise<string> {
  const path = join(folder, name);
  await writeFile(path, text, { mode });
  await chmod(path, mode);
  return path;
}

describe('loadSealSigning', () => {
  it('is unconfigured when no key file is named', async () => {
    expect(await loadSealSigning({})).toEqual({ state: 'unconfigured' });
    expect(await loadSealSigning({ [KEY_FILE]: '' })).toEqual({ state: 'unconfigured' });
  });

  it('signs the 32 bytes of a seal hash with the evidence key, and the signature verifies against its public key', async () => {
    const path = await keyFile('good.pem', pem, 0o600);
    const signing = await loadSealSigning({ [KEY_FILE]: path });
    expect(signing.state).toBe('ready');
    if (signing.state !== 'ready') return;
    const hash = Buffer.alloc(32, 7);
    const signature = await signing.sign(hash);
    expect(signature).toHaveLength(64);
    const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(verifyPackSignature(publicKeyPem, hash, signature)).toBe(true);
    expect(verifyPackSignature(publicKeyPem, Buffer.alloc(32, 8), signature)).toBe(false);
  });

  it.each([
    ['a file that others can read', 'group.pem', pem, 0o640],
    ['a file that holds no key', 'text.pem', 'not a key at all', 0o600],
    ['a file that holds a key of another kind', 'ec.pem', generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), 0o600],
  ] as const)('refuses %s with sentences that hold no part of the file', async (_name, file, text, mode) => {
    const path = await keyFile(file, text, mode);
    const signing = await loadSealSigning({ [KEY_FILE]: path });
    expect(signing.state).toBe('refused');
    if (signing.state !== 'refused') return;
    expect(signing.problems.length).toBeGreaterThan(0);
    const said = signing.problems.join('\n');
    expect(said).not.toContain(body.slice(10, 30));
    expect(said).not.toContain('PRIVATE KEY');
    expect(said).toContain(KEY_FILE);
  });

  it('refuses a relative path and a file that is not there', async () => {
    expect((await loadSealSigning({ [KEY_FILE]: 'key.pem' })).state).toBe('refused');
    expect((await loadSealSigning({ [KEY_FILE]: join(folder, 'missing.pem') })).state).toBe('refused');
  });
});
