import dns from 'node:dns';
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checksumsText } from './checksums.js';
import { PackKeyError } from './signer.js';
import { entriesOfBuilt, buildSigned, input, joinChunks, testPrivateKeyPem, testPublicKeyPem, testSigner, withEntry, withoutEntry, zipEntries } from './testing/pack-fixtures.js';
import { FINDING_CODES, quoteName, verifyPack, type Finding } from './verify-pack.js';
import { PackZipError } from './zip.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const other = generateKeyPairSync('ed25519');
const otherPublicPem = other.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const rsaPublicPem = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();

const built = async (overrides = {}) => buildSigned(input(overrides));
const entriesOf = async (overrides = {}) => entriesOfBuilt(await built(overrides));
const codes = (findings: readonly Finding[]) => findings.map((finding) => finding.code);
const failed = (bytes: Uint8Array, key = testPublicKeyPem): readonly Finding[] => {
  const result = verifyPack(bytes, key);
  if (result.ok) throw new Error('the pack was not refused');
  return result.findings;
};

describe('an untouched pack', () => {
  it('passes and carries the pack hash, the pack id, the capture time and the key id', async () => {
    const pack = await built();
    const result = verifyPack(joinChunks(pack.chunks), testPublicKeyPem);
    expect(result).toMatchObject({ ok: true, report: { packSha256: pack.sha256, packId: 'pack-1', capturedAtUtc: '2026-12-09T10:00:00Z', signingKeyId: testSigner.keyId } });
  });

  it('passes a partial capture with unavailable references, and says both', async () => {
    const pack = await built({ manifest: { ...input().manifest, completeness: { partial: true, unavailableEvidenceRefs: ['ev-9', 'ev-10'] } } });
    expect(verifyPack(joinChunks(pack.chunks), testPublicKeyPem)).toMatchObject({ ok: true, report: { partial: true, unavailableEvidenceRefs: 2 } });
  });

  it.each(['investigator.g2.s0.m1', 'investigator.g2.s0.m1.r0123456789abcdef', 'investigator.g2.s0.m1.pfedcba9876543210', 'investigator.g2.s0.m1.r0123456789abcdef.pfedcba9876543210'])('passes a pack that states the version of a decision, %s', async (version) => {
    const pack = await built({ manifest: { ...input().manifest, policy: { ...input().manifest.policy, version } } });
    expect(verifyPack(joinChunks(pack.chunks), testPublicKeyPem)).toMatchObject({ ok: true, report: { packId: 'pack-1' } });
  });

  it('passes with and without the picture of the view, and says which', async () => {
    const without = verifyPack(joinChunks((await built()).chunks), testPublicKeyPem);
    const withImage = verifyPack(joinChunks((await built({ viewImage: PNG })).chunks), testPublicKeyPem);
    expect(without).toMatchObject({ ok: true, report: { imagePresent: false } });
    expect(withImage).toMatchObject({ ok: true, report: { imagePresent: true } });
  });
});

describe('the key', () => {
  it.each([
    ['text that is not a key', 'junk text'],
    ['a private key', testPrivateKeyPem],
    ['a key of another type', rsaPublicPem],
  ])('refuses %s with a PackKeyError that holds none of the text', async (_name, text) => {
    const bytes = joinChunks((await built()).chunks);
    let caught: unknown;
    try {
      verifyPack(bytes, text);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PackKeyError);
    expect(String((caught as Error).message)).not.toContain(text.slice(0, 20));
  });
});

describe('damage', () => {
  it('names a changed file', async () => {
    const entries = await entriesOf();
    const bytes = zipEntries(withEntry(entries, 'elements.jsonl', 'changed\n'));
    expect(failed(bytes)).toEqual([{ code: 'file-changed', file: '"elements.jsonl"' }]);
  });

  it.each([
    ['a listed file', 'queries.jsonl'],
    ['the manifest', 'manifest.json'],
    ['the sums', 'SHA256SUMS'],
  ])('names %s that was removed', async (_name, name) => {
    const bytes = zipEntries(withoutEntry(await entriesOf(), name));
    expect(failed(bytes)).toContainEqual({ code: 'file-missing', file: quoteName(name) });
  });

  it('names a required file that is in the zip but not in the sums', async () => {
    const entries = await entriesOf();
    const sums = checksumsText(entries.filter((entry) => entry.name !== 'evidence.jsonl' && entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig'));
    const findings = failed(zipEntries(withEntry(entries, 'SHA256SUMS', sums)));
    expect(findings).toContainEqual({ code: 'file-unlisted', file: '"evidence.jsonl"' });
    expect(codes(findings)).not.toContain('file-missing');
  });

  it.each(['Manifest.json', 'elements.json', 'folder/elements.jsonl', 'extra.txt'])('names an added file, %s, whether or not it is listed', async (name) => {
    const entries = await entriesOf();
    const added = [...entries.slice(0, -2), { name, bytes: Buffer.from('x') }, ...entries.slice(-2)];
    const listedSums = checksumsText(added.filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig'));
    expect(failed(zipEntries(added))).toContainEqual({ code: 'file-extra', file: quoteName(name) });
    expect(failed(zipEntries(withEntry(added, 'SHA256SUMS', listedSums)))).toContainEqual({ code: 'file-extra', file: quoteName(name) });
  });

  it('names a name that appears twice and does not read either copy as the only one', async () => {
    const entries = await entriesOf();
    const doubled = [...entries.slice(0, -2), { name: 'queries.jsonl', bytes: Buffer.from('other\n') }, ...entries.slice(-2)];
    const findings = failed(zipEntries(doubled));
    expect(findings).toEqual([{ code: 'file-duplicate', file: '"queries.jsonl"' }]);
  });

  it('names an edited manifest as a changed file', async () => {
    const entries = await entriesOf();
    const manifest = Buffer.from(entries.find((entry) => entry.name === 'manifest.json')?.bytes ?? []).toString('utf8').replace('pack-1', 'pack-2');
    expect(failed(zipEntries(withEntry(entries, 'manifest.json', manifest)))).toEqual([{ code: 'file-changed', file: '"manifest.json"' }]);
  });

  it('refuses sums replaced by consistent ones with the signature kept, and nothing else', async () => {
    const entries = await entriesOf();
    const changed = withEntry(entries, 'queries.jsonl', 'x\n');
    const sums = checksumsText(changed.filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig'));
    expect(failed(zipEntries(withEntry(changed, 'SHA256SUMS', sums)))).toEqual([{ code: 'signature-invalid', file: '"SHA256SUMS.sig"' }]);
  });

  it('refuses a pack checked with the key of another signer as the wrong key, not as an invalid signature', async () => {
    const findings = failed(joinChunks((await built()).chunks), otherPublicPem);
    expect(findings).toEqual([{ code: 'wrong-key', file: '"manifest.json"' }]);
  });

  it('refuses a pack that is signed by the given key but whose manifest names another key', async () => {
    const entries = await entriesOf();
    const manifest = JSON.parse(Buffer.from(entries.find((entry) => entry.name === 'manifest.json')?.bytes ?? []).toString('utf8')) as Record<string, unknown>;
    const changed = withEntry(entries, 'manifest.json', JSON.stringify({ ...manifest, signingKeyId: 'c'.repeat(64) }));
    const sums = Buffer.from(checksumsText(changed.filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig')));
    const resigned = withEntry(withEntry(changed, 'SHA256SUMS', sums), 'SHA256SUMS.sig', sign(null, sums, createPrivateKey(testPrivateKeyPem)));
    expect(failed(zipEntries(resigned))).toEqual([{ code: 'wrong-key', file: '"manifest.json"' }]);
  });

  it.each([
    ['no signature', (entries: ReturnType<typeof withoutEntry>) => withoutEntry(entries, 'SHA256SUMS.sig'), 'signature-missing'],
    ['a short signature', (entries: ReturnType<typeof withoutEntry>) => withEntry(entries, 'SHA256SUMS.sig', Buffer.alloc(10)), 'signature-invalid'],
    ['a signature of other bytes', (entries: ReturnType<typeof withoutEntry>) => withEntry(entries, 'SHA256SUMS.sig', Buffer.from(other.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(0, 64))), 'signature-invalid'],
  ])('refuses %s', async (_name, change, code) => {
    expect(codes(failed(zipEntries(change(await entriesOf()))))).toEqual([code]);
  });

  it('refuses a manifest that does not fit the schema, a version it does not know, and objects that differ from the files', async () => {
    const entries = await entriesOf();
    const manifestText = Buffer.from(entries.find((entry) => entry.name === 'manifest.json')?.bytes ?? []).toString('utf8');
    const resign = (manifest: string) => {
      const changed = withEntry(entries, 'manifest.json', manifest);
      const sums = checksumsText(changed.filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig'));
      return zipEntries(withEntry(changed, 'SHA256SUMS', sums));
    };
    const parsed: Record<string, unknown> = JSON.parse(manifestText);
    expect(codes(failed(resign(JSON.stringify({ ...parsed, packId: 7 }))))).toContain('manifest-invalid');
    expect(codes(failed(resign('not json')))).toContain('manifest-invalid');
    expect(codes(failed(resign(JSON.stringify({ ...parsed, formatVersion: 3 }))))).toContain('format-version-unsupported');
    expect(codes(failed(resign(JSON.stringify({ ...parsed, formatVersion: 3 }))))).not.toContain('manifest-invalid');
    expect(codes(failed(resign(JSON.stringify({ ...parsed, objects: [] }))))).toContain('manifest-objects-mismatch');
  });

  it.each([
    ['format 2 that states none', 2, 'none'],
    ['format 2 that states the version of a person', 2, 'investigator.g2'],
    ['format 2 that states a number', 2, 7],
    ['format 1 that states a text', 1, 'investigator.g2.s0.m0'],
    ['format 2 whose rule part is cut short', 2, 'investigator.g2.s0.m0.r0123456789abcde'],
    ['format 2 whose marks part is cut short', 2, 'investigator.g2.s0.m0.pfedcba987654321'],
  ])('refuses a signed manifest of %s', async (_name, formatVersion, version) => {
    const entries = await entriesOf();
    const parsed = JSON.parse(Buffer.from(entries.find((entry) => entry.name === 'manifest.json')?.bytes ?? []).toString('utf8')) as { policy: Record<string, unknown> };
    const changed = withEntry(entries, 'manifest.json', JSON.stringify({ ...parsed, formatVersion, policy: { ...parsed.policy, version } }));
    const sums = checksumsText(changed.filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig'));
    const signed = withEntry(withEntry(changed, 'SHA256SUMS', sums), 'SHA256SUMS.sig', sign(null, Buffer.from(sums), createPrivateKey(testPrivateKeyPem)));
    expect(codes(failed(zipEntries(signed)))).toEqual(['manifest-invalid']);
  });

  describe('the picture and what the manifest says of it', () => {
    const PICTURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);
    const signedWith = (entries: ReturnType<typeof withoutEntry>, manifest: Record<string, unknown>) => {
      const changed = withEntry(entries, 'manifest.json', JSON.stringify(manifest));
      const sums = Buffer.from(checksumsText(changed.filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig')));
      return zipEntries(withEntry(withEntry(changed, 'SHA256SUMS', sums), 'SHA256SUMS.sig', sign(null, sums, createPrivateKey(testPrivateKeyPem))));
    };
    const manifestOf = (entries: ReturnType<typeof withoutEntry>) => JSON.parse(Buffer.from(entries.find((entry) => entry.name === 'manifest.json')?.bytes ?? []).toString('utf8')) as Record<string, unknown>;
    const absent = [{ path: 'view.png', reason: 'not-drawn' }];

    it('refuses a pack that holds view.png while its manifest says the picture is absent, with that finding alone', async () => {
      const withPicture = await entriesOf({ viewImage: PICTURE });
      expect(failed(signedWith(withPicture, { ...manifestOf(withPicture), absent }))).toEqual([{ code: 'manifest-absent-but-present', file: '"manifest.json"' }]);
    });

    it('does not say the pack holds the picture when only the signed list names it and the file is not in the zip', async () => {
      const withPicture = await entriesOf({ viewImage: PICTURE });
      const without = await entriesOf({});
      const sums = Buffer.from(checksumsText(withPicture.filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig')));
      const changed = withEntry(withEntry(withEntry(without, 'manifest.json', JSON.stringify({ ...manifestOf(without), absent })), 'SHA256SUMS', sums), 'SHA256SUMS.sig', sign(null, sums, createPrivateKey(testPrivateKeyPem)));
      const found = codes(failed(zipEntries(changed)));
      expect(found).toContain('file-missing');
      expect(found).not.toContain('manifest-absent-but-present');
    });

    it('also refuses the pack whose manifest lists the picture as an object and as absent, the objects check reporting before it when the files differ', async () => {
      const without = await entriesOf();
      const base = manifestOf(without);
      const objects = [...(base.objects as unknown[]), { path: 'view.png', mediaType: 'image/png' }];
      expect(codes(failed(signedWith(without, { ...base, objects, absent })))).toEqual(['manifest-objects-mismatch']);
      const withPicture = await entriesOf({ viewImage: PICTURE });
      expect(codes(failed(signedWith(withPicture, { ...manifestOf(withPicture), absent })))).toEqual(['manifest-absent-but-present']);
    });

    it('passes a pack with no picture that says so, one with the picture that says nothing, and a manifest with neither', async () => {
      const without = await entriesOf();
      expect(manifestOf(without)).toMatchObject({ absent });
      expect(verifyPack(zipEntries(without), testPublicKeyPem)).toEqual({ ok: true, report: expect.objectContaining({ imagePresent: false }) });
      const withPicture = await entriesOf({ viewImage: PICTURE });
      expect(manifestOf(withPicture)).not.toHaveProperty('absent');
      expect(verifyPack(zipEntries(withPicture), testPublicKeyPem)).toEqual({ ok: true, report: expect.objectContaining({ imagePresent: true }) });
      const { absent: _removed, ...older } = manifestOf(without);
      expect(verifyPack(signedWith(without, older), testPublicKeyPem)).toEqual({ ok: true, report: expect.objectContaining({ imagePresent: false }) });
    });
  });

  it('lists each of several damages once, in a fixed order, and holds no content of the pack', async () => {
    const entries = await entriesOf();
    const damaged = withoutEntry(withEntry(entries, 'elements.jsonl', 'SECRET-CONTENT\n'), 'queries.jsonl');
    const findings = failed(zipEntries([...damaged, { name: 'extra.txt', bytes: Buffer.from('SECRET-CONTENT') }]));
    expect(codes(findings)).toEqual(['file-extra', 'file-missing', 'file-changed']);
    expect(JSON.stringify(findings)).not.toContain('SECRET');
    expect(codes(findings)).toEqual([...codes(findings)].sort((a, b) => FINDING_CODES.indexOf(a) - FINDING_CODES.indexOf(b)));
  });

  it('quotes, escapes and cuts a name from the pack', async () => {
    const entries = await entriesOf();
    const hostile = '\u001b[2Jevil\nname';
    const long = 'x'.repeat(300);
    const findings = failed(zipEntries([...entries, { name: hostile, bytes: Buffer.from('1') }, { name: long, bytes: Buffer.from('1') }]));
    const files = findings.filter((finding) => finding.code === 'file-extra').map((finding) => finding.file ?? '');
    expect(files).toContain('"\\u{1b}[2Jevil\\u{a}name"');
    expect(files.some((file) => file.length < 110 && file.endsWith('…"'))).toBe(true);
    for (const file of files) expect(file).toMatch(/^"[\x20-\x7e…]*"$/u);
  });

  it('names a zip entry that does not match its header and nothing else', async () => {
    const bytes = Buffer.from(joinChunks((await built()).chunks));
    const at = bytes.indexOf(Buffer.from('"packId"'));
    bytes[at + 3] = bytes[at + 3] === 0x78 ? 0x79 : 0x78;
    expect(failed(bytes)).toEqual([{ code: 'entry-damaged' }]);
  });

  it('rejects bytes that are not a pack zip, a truncated zip included', async () => {
    const bytes = joinChunks((await built()).chunks);
    expect(() => verifyPack(bytes.subarray(0, bytes.length - 30), testPublicKeyPem)).toThrow(PackZipError);
    expect(() => verifyPack(Buffer.from('plain text'), testPublicKeyPem)).toThrow(PackZipError);
  });

  it.each([
    ['a bad line', 'not a checksum line\n'],
    ['a repeated name', `${'a'.repeat(64)}  elements.jsonl\n${'b'.repeat(64)}  elements.jsonl\n`],
    ['a name with a path', `${'a'.repeat(64)}  dir/elements.jsonl\n`],
    ['no final newline', `${'a'.repeat(64)}  elements.jsonl`],
  ])('refuses sums with %s', async (_name, text) => {
    const findings = failed(zipEntries(withEntry(await entriesOf(), 'SHA256SUMS', text)));
    expect(findings).toContainEqual({ code: 'checksums-invalid', file: '"SHA256SUMS"' });
    expect(codes(findings)).not.toContain('file-changed');
  });

  it('keeps passing the same pack after the helpers rebuild it with no change', async () => {
    expect(verifyPack(zipEntries(await entriesOf()), testPublicKeyPem).ok).toBe(true);
  });
});

describe('what the verifier touches', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads no file, opens no socket, looks up no name and reads no environment variable', async () => {
    const bytes = joinChunks((await built()).chunks);
    const forbidden = (what: string) => () => {
      throw new Error(`the verifier used ${what}`);
    };
    for (const name of ['readFileSync', 'openSync', 'readSync', 'statSync'] as const) vi.spyOn(fs, name).mockImplementation(forbidden(name));
    vi.spyOn(fs.promises, 'readFile').mockImplementation(forbidden('readFile'));
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(forbidden('connect'));
    vi.spyOn(dns, 'lookup').mockImplementation(forbidden('lookup'));
    const realEnv = process.env;
    Object.defineProperty(process, 'env', { value: new Proxy({}, { get: forbidden('process.env'), has: forbidden('process.env'), ownKeys: forbidden('process.env') }), configurable: true });
    try {
      expect(verifyPack(bytes, testPublicKeyPem).ok).toBe(true);
    } finally {
      Object.defineProperty(process, 'env', { value: realEnv, configurable: true });
    }
  });
});
