import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPack, createLocalSigner, readPack, zipChunks } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import { composeProfileExtensions } from './compose.js';
import { runExtensionCommand } from './extension-command.js';

const pair = generateKeyPairSync('ed25519');
const manifest = {
  packId: 'pack-1',
  investigationId: 'inv-1',
  sourceId: 'alpha',
  capturedAtUtc: '2026-12-09T10:00:00Z',
  captureWindow: { from: '2026-12-09T10:00:00Z', to: '2026-12-09T10:00:05Z' },
  sourceReadContext: { database: 'neo4j', serverVersion: '5.26.0', bookmarks: ['bm-1'] },
  policy: { version: 1, principalRef: 'principal-1', redactionProfile: 'investigator' },
  completeness: { partial: false, unavailableEvidenceRefs: [] },
  retention: { class: 'customer-default', legalHold: false },
  generator: { neburyxVersion: '0.2.0' },
};

let folder = '';
const at = (name: string) => join(folder, name);

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ask-evidence-'));
  const signer = createLocalSigner(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  const pack = Buffer.concat((await buildPack({ manifest, elements: [], evidence: [], queries: [] }, signer)).chunks);
  const damaged = Buffer.from(pack);
  const packIdAt = damaged.indexOf(Buffer.from('"packId"'));
  damaged[packIdAt + 3] = damaged[packIdAt + 3] === 0x78 ? 0x79 : 0x78;
  await writeFile(at('changed.zip'), Buffer.concat(zipChunks(readPack(pack).files.map((file) => (file.name === 'queries.jsonl' ? { name: file.name, bytes: Buffer.from('changed\n') } : file)))));
  await writeFile(at('pack.zip'), pack);
  await writeFile(at('damaged.zip'), damaged);
  await writeFile(at('key.pem'), pair.publicKey.export({ type: 'spki', format: 'pem' }).toString());
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe('verify-pack through the composed extension', () => {
  const composed = composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()]);
  const run = async (args: string[], env: Record<string, string | undefined> = {}) => {
    const out: string[] = [];
    const code = await runExtensionCommand(['verify-pack', ...args], env, { stdout: { write: (text) => out.push(text) }, stderr: { write: (text) => out.push(text) } }, { load: () => Promise.resolve(composed) });
    return { code, out: out.join('') };
  };

  it('gives 0 for a good pack, 1 for a changed or damaged one and 2 for an unreadable input, whatever the settings', async () => {
    for (const env of [{}, { NEBURYX_EVIDENCE_SIGNING_KEY_FILE: 'relative.pem', NEBURYX_EVIDENCE_STORE_DIR: 'relative' }]) {
      expect(await run([at('pack.zip'), '--public-key', at('key.pem')], env)).toMatchObject({ code: 0 });
      expect(await run([at('changed.zip'), '--public-key', at('key.pem')], env)).toMatchObject({ code: 1, out: expect.stringContaining('file-changed') as string });
      expect(await run([at('damaged.zip'), '--public-key', at('key.pem')], env)).toMatchObject({ code: 1, out: expect.stringContaining('entry-damaged') as string });
      expect(await run([at('missing.zip'), '--public-key', at('key.pem')], env)).toMatchObject({ code: 2 });
    }
  });

  it('is carried by the evidence extension and no longer by the Ask extension', () => {
    expect(createEnterpriseExtension().commands).toBeUndefined();
    expect(composed.commands?.map((command) => command.name)).toEqual(['verify-pack']);
  });
});
