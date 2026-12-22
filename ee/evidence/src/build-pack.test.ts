import { PACK_NOTICE, packManifestSchema } from '@neburyx/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import { PackBuildError, type BuiltPack, type PackInput } from './build-pack.js';
import { sha256Hex } from './checksums.js';
import { buildSigned, input, node, query, testSigner } from './testing/pack-fixtures.js';
import { readPack } from './read-pack.js';

const joined = (chunks: readonly Uint8Array[]): Buffer => Buffer.concat(chunks);

describe('building a pack', () => {
  let built: BuiltPack;
  let files: ReturnType<typeof readPack>['files'];
  beforeAll(async () => {
    built = await buildSigned(input());
    files = readPack(joined(built.chunks)).files;
  });
  const bytesOf = (name: string): Buffer => Buffer.from(files.find((file) => file.name === name)?.bytes ?? []);

  it('holds the six files of the layout, each once', () => {
    expect(files.map((file) => file.name)).toEqual(['manifest.json', 'elements.jsonl', 'evidence.jsonl', 'queries.jsonl', 'SHA256SUMS', 'SHA256SUMS.sig']);
  });

  it('writes a manifest of format 1 byte for byte as a pack without a sign-in has always had it', () => {
    expect(bytesOf('manifest.json').toString('utf8')).toBe(`{"absent":[{"path":"view.png","reason":"not-drawn"}],"captureWindow":{"from":"2026-12-09T10:00:00Z","to":"2026-12-09T10:00:05Z"},"capturedAtUtc":"2026-12-09T10:00:00Z","completeness":{"partial":false,"unavailableEvidenceRefs":[]},"counts":{"edges":1,"evidenceRefs":2,"nodes":2},"formatVersion":1,"generator":{"neburyxVersion":"0.2.0"},"investigationId":"inv-1","notice":"Not a legal archive. Immutability does not make a pack legal evidence. Chain of custody and retention follow customer policy.","objects":[{"mediaType":"application/x-ndjson","path":"elements.jsonl"},{"mediaType":"application/x-ndjson","path":"evidence.jsonl"},{"mediaType":"application/x-ndjson","path":"queries.jsonl"}],"packId":"pack-1","policy":{"principalRef":"principal-1","redactionProfile":"investigator","version":7},"retention":{"class":"customer-default","legalHold":false},"signingKeyId":"${testSigner.keyId}","sourceId":"alpha","sourceReadContext":{"bookmarks":["bm-1"],"database":"neo4j","serverVersion":"5.26.0"}}\n`);
  });

  it('adds view.png when the picture is given, and lists it in the sums', async () => {
    const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const withPicture = readPack(joined((await buildSigned(input({ viewImage: picture }))).chunks)).files;
    expect(withPicture.map((file) => file.name)).toEqual(['manifest.json', 'elements.jsonl', 'evidence.jsonl', 'queries.jsonl', 'view.png', 'SHA256SUMS', 'SHA256SUMS.sig']);
    const sums = Buffer.from(withPicture.find((file) => file.name === 'SHA256SUMS')?.bytes ?? []).toString('utf8');
    expect(sums).toContain(`${sha256Hex(picture)}  view.png\n`);
  });

  it('writes a manifest that the schema accepts and that carries the notice', () => {
    const manifest = JSON.parse(bytesOf('manifest.json').toString('utf8')) as unknown;
    expect(packManifestSchema.safeParse(manifest).success).toBe(true);
    expect(packManifestSchema.parse(manifest).notice).toBe(PACK_NOTICE);
  });

  it('lists every file but the sums in sha256sum format, each value recomputed', () => {
    const lines = bytesOf('SHA256SUMS').toString('utf8').split('\n');
    expect(lines.pop()).toBe('');
    expect(lines.map((line) => line.split('  ')[1])).toEqual(['manifest.json', 'elements.jsonl', 'evidence.jsonl', 'queries.jsonl']);
    for (const line of lines) {
      const [hash, name] = line.split('  ');
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hash).toBe(sha256Hex(bytesOf(name ?? '')));
    }
  });

  it('gives the pack hash as the hash of the sums and writes it nowhere in the pack', () => {
    expect(built.sha256).toBe(sha256Hex(bytesOf('SHA256SUMS')));
    for (const file of files) expect(Buffer.from(file.bytes).toString('latin1')).not.toContain(built.sha256);
  });

  it.each([
    ['elements.jsonl', { elements: [{ kind: 'node', element: { ...node('g-1'), extra: 1 } }] }, 1],
    ['evidence.jsonl', { evidence: [{ evidenceRefs: [] }] }, 1],
    ['queries.jsonl', { queries: [query, { ...query, templateSha256: 'nope' }] }, 2],
  ])('refuses a bad line of %s, naming the file and the line', async (file, override, line) => {
    expect.assertions(3);
    try {
      // The lines are invalid on purpose, so the override cannot satisfy the input type.
      await buildSigned(input(override as unknown as Partial<PackInput>));
    } catch (error) {
      if (!(error instanceof PackBuildError)) throw error;
      expect(error.file).toBe(file);
      expect(error.line).toBe(line);
      expect(error.message).not.toContain('nope');
    }
  });

  it('refuses a manifest field that does not fit, naming the field', async () => {
    const base = input();
    await expect(buildSigned({ ...base, manifest: { ...base.manifest, packId: '' } })).rejects.toThrow(/manifest\.json: does not fit the schema at packId/);
  });
});
