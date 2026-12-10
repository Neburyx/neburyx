import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSigningKey, SIGNING_KEY_FILE_VARIABLE } from './signing-key.js';
import { testPrivateKeyPem, testSigner } from './testing/pack-fixtures.js';

const CANARY = 'CANARY-KEY-TEXT-0451';
let dir = '';
const file = (name: string): string => join(dir, name);
const put = async (name: string, text: string, mode = 0o600): Promise<string> => {
  await writeFile(file(name), text, { mode });
  await chmod(file(name), mode);
  return file(name);
};
const load = (path: string | undefined) => loadSigningKey(path === undefined ? {} : { [SIGNING_KEY_FILE_VARIABLE]: path });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'signing-key-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the signing key file', () => {
  it('gives the signer of an owner-only Ed25519 PKCS#8 file', async () => {
    const result = await load(await put('good.pem', testPrivateKeyPem));
    expect(result.state === 'ready' && result.signer.keyId).toBe(testSigner.keyId);
  });

  it.each([['unset', undefined], ['empty', '']])('is unconfigured when the variable is %s', async (_name, value) => {
    expect(await loadSigningKey(value === undefined ? {} : { [SIGNING_KEY_FILE_VARIABLE]: value })).toEqual({ state: 'unconfigured' });
  });

  it('refuses each bad case with one sentence that names the variable and holds none of the text', async () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
      ['a relative path', 'keys/signing.pem', /absolute/],
      ['a missing file', file('missing.pem'), /does not exist/],
      ['a directory', dir, /regular file/],
      ['an empty file', await put('empty.pem', ''), /empty/],
      ['a group-readable file', await put('group.pem', testPrivateKeyPem, 0o640), /group or others/],
      ['text that is not a key', await put('junk.pem', CANARY), /PEM private key/],
      ['a key of another type', await put('ec.pem', `${ec}${CANARY}`), /not an Ed25519 key/],
    ];
    for (const [, path, pattern] of cases) {
      const result = await load(path);
      expect(result.state).toBe('refused');
      if (result.state !== 'refused') continue;
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]).toContain(SIGNING_KEY_FILE_VARIABLE);
      expect(result.problems[0]).toMatch(pattern);
      expect(result.problems[0]).not.toContain(CANARY);
    }
  });

  // The superuser reads any file whatever its mode, so the case cannot be made as root.
  it.skipIf(process.getuid?.() === 0)('refuses a file the process cannot read', async () => {
    const result = await load(await put('locked.pem', testPrivateKeyPem, 0o000));
    expect(result.state === 'refused' && result.problems[0]).toMatch(/cannot be read by this process/);
  });
});
