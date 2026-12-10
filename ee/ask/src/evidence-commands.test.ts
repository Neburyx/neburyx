import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPack, createLocalSigner, readPack, zipChunks } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnterpriseExtension } from './index.js';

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

describe('the commands of the enterprise extension', () => {
  it('carries verify-pack, which checks a pack file with no database address or setting in the environment', async () => {
    const command = createEnterpriseExtension().commands?.find((candidate) => candidate.name === 'verify-pack');
    expect(command).toBeDefined();
    const run = async (file: string) => {
      const out: string[] = [];
      const code = await (command?.run([at(file), '--public-key', at('key.pem')], {}, { stdout: { write: (text) => out.push(text) }, stderr: { write: (text) => out.push(text) } }) ?? Promise.resolve(-1));
      return { code, out: out.join('') };
    };
    expect(await run('pack.zip')).toMatchObject({ code: 0 });
    expect(await run('changed.zip')).toMatchObject({ code: 1, out: expect.stringContaining('file-changed') as string });
    expect(await run('damaged.zip')).toMatchObject({ code: 1, out: expect.stringContaining('entry-damaged') as string });
  });
});
