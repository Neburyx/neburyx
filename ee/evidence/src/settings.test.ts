import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EVIDENCE_SETTING_NAMES } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEvidenceSettings } from './settings.js';
import { testPrivateKeyPem, testSigner } from './testing/pack-fixtures.js';

const CANARY = 'CANARY-PATH-0451';
const KEY = EVIDENCE_SETTING_NAMES.signingKeyFile;
const STORE = EVIDENCE_SETTING_NAMES.storeDirectory;
let root = '';
let goodKey = '';
let goodDir = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'evidence-settings-'));
  goodKey = join(root, 'good.pem');
  await writeFile(goodKey, testPrivateKeyPem, { mode: 0o600 });
  await chmod(goodKey, 0o600);
  goodDir = join(root, 'store');
  await mkdir(goodDir);
});
afterAll(async () => {
  await chmod(join(root, 'locked'), 0o700).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

describe('the two evidence settings', () => {
  it('uses the names the contracts share', () => {
    expect([KEY, STORE]).toEqual(['NEBURYX_EVIDENCE_SIGNING_KEY_FILE', 'NEBURYX_EVIDENCE_STORE_DIR']);
  });

  it.each([['none set', {}], ['both empty', { [KEY]: '', [STORE]: '' }]])('is unconfigured, not-configured: %s', async (_name, env) => {
    expect(await loadEvidenceSettings(env)).toEqual({ state: 'unconfigured', reason: 'not-configured' });
  });

  it('is unconfigured with the reason of the one that is missing, when the one set is accepted', async () => {
    expect(await loadEvidenceSettings({ [KEY]: goodKey })).toEqual({ state: 'unconfigured', reason: 'store-not-configured' });
    expect(await loadEvidenceSettings({ [STORE]: goodDir })).toEqual({ state: 'unconfigured', reason: 'key-not-configured' });
  });

  it('is ready with the signer and the directory when both are good', async () => {
    const settings = await loadEvidenceSettings({ [KEY]: goodKey, [STORE]: goodDir });
    expect(settings.state === 'ready' && [settings.signer.keyId, settings.directory]).toEqual([testSigner.keyId, goodDir]);
  });

  it('refuses a bad key whatever the store says, with the sentences of the key check and none of the key text', async () => {
    const bad = join(root, 'bad.pem');
    await writeFile(bad, `-----BEGIN PRIVATE KEY-----\n${CANARY}\n-----END PRIVATE KEY-----\n`, { mode: 0o600 });
    for (const env of [{ [KEY]: bad, [STORE]: goodDir }, { [KEY]: bad }, { [KEY]: join(root, 'missing.pem') }]) {
      const settings = await loadEvidenceSettings(env);
      expect(settings.state).toBe('refused');
      const problems = settings.state === 'refused' ? settings.problems : [];
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(KEY);
      expect(problems.join()).not.toContain(CANARY);
    }
  });

  it('refuses a store path that is relative, missing, not a folder or not writable, with or without a key, creating no folder', async () => {
    const file = join(root, 'plain-file');
    await writeFile(file, 'x');
    const locked = join(root, 'locked');
    await mkdir(locked);
    await chmod(locked, 0o500);
    const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
      ['relative', `${CANARY}/store`, /absolute/],
      ['missing', join(root, `${CANARY}-missing`), /does not exist/],
      ['not a folder', file, /not a folder/],
      ...(process.getuid?.() === 0 ? [] : [['not writable', locked, /cannot be written/] as const]),
    ];
    const before = await readdir(root);
    for (const [name, path, pattern] of cases) {
      for (const env of [{ [STORE]: path }, { [STORE]: path, [KEY]: goodKey }]) {
        const settings = await loadEvidenceSettings(env);
        expect([name, settings.state]).toEqual([name, 'refused']);
        const problems = settings.state === 'refused' ? settings.problems : [];
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatch(pattern);
        expect(problems[0]).toContain(STORE);
        expect(problems[0]).not.toContain(CANARY);
      }
    }
    expect(await readdir(root)).toEqual(before);
  });

  it('reports both problems when the key and the folder are both refused', async () => {
    const settings = await loadEvidenceSettings({ [KEY]: 'relative.pem', [STORE]: 'relative' });
    expect(settings.state === 'refused' && settings.problems).toHaveLength(2);
  });

  it('writes nothing: the store folder is left empty', async () => {
    await loadEvidenceSettings({ [KEY]: goodKey, [STORE]: goodDir });
    expect(await readdir(goodDir)).toEqual([]);
  });
});
