import { createHash, createPublicKey } from 'node:crypto';
import { PACK_FILE_NAMES, PACK_FORMAT_VERSIONS, packManifestSchema, type PackManifest } from '@neburyx/contracts';
import { sha256Hex } from './checksums.js';
import { PackKeyError, SIGNATURE_LENGTH, verifyPackSignature } from './signer.js';
import { PackZipError, readZip, type ZipEntry } from './zip.js';

/** In the order a report lists them. */
export const FINDING_CODES = [
  'entry-damaged',
  'file-duplicate',
  'file-extra',
  'file-missing',
  'file-unlisted',
  'file-changed',
  'checksums-invalid',
  'format-version-unsupported',
  'manifest-invalid',
  'manifest-objects-mismatch',
  'manifest-absent-but-present',
  'signature-missing',
  'signature-invalid',
  'wrong-key',
] as const;

export type FindingCode = (typeof FINDING_CODES)[number];

export interface Finding {
  readonly code: FindingCode;
  /** The name of the file the finding is about, quoted and escaped by `quoteName`; absent when it is about the pack as a whole. */
  readonly file?: string;
}

export interface PackReport {
  /** `sha256(SHA256SUMS)`, in hex: the pack hash. */
  readonly packSha256: string;
  readonly packId: string;
  readonly capturedAtUtc: string;
  readonly signingKeyId: string;
  readonly partial: boolean;
  readonly unavailableEvidenceRefs: number;
  readonly imagePresent: boolean;
}

export type VerifyResult = { readonly ok: true; readonly report: PackReport } | { readonly ok: false; readonly findings: readonly Finding[] };

const MAX_NAME_CHARACTERS = 100;
const PRIVATE_KEY_MARKER = 'PRIVATE KEY';
const PAYLOAD_NAMES: readonly string[] = [PACK_FILE_NAMES.manifest, PACK_FILE_NAMES.elements, PACK_FILE_NAMES.evidence, PACK_FILE_NAMES.queries, PACK_FILE_NAMES.viewImage];
const REQUIRED_PAYLOAD_NAMES: readonly string[] = PAYLOAD_NAMES.filter((name) => name !== PACK_FILE_NAMES.viewImage);
const KNOWN_NAMES: ReadonlySet<string> = new Set([...PAYLOAD_NAMES, PACK_FILE_NAMES.checksums, PACK_FILE_NAMES.signature]);
const CHECKSUM_LINE = /^([0-9a-f]{64}) {2}([^\n]+)$/;

/** A name from a pack that cannot be trusted, made safe to print: cut to a length, every character outside printable ASCII escaped, and quoted. */
export function quoteName(name: string): string {
  const kept = Array.from(name).slice(0, MAX_NAME_CHARACTERS);
  const escaped = kept.map((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code >= 0x20 && code <= 0x7e && character !== '"' && character !== '\\' ? character : `\\u{${code.toString(16)}}`;
  });
  return `"${escaped.join('')}${Array.from(name).length > MAX_NAME_CHARACTERS ? '…' : ''}"`;
}

function readPublicKey(publicKeyPem: string) {
  if (publicKeyPem.includes(PRIVATE_KEY_MARKER)) throw new PackKeyError('not-a-key', 'public');
  let key;
  try {
    key = createPublicKey({ key: publicKeyPem, format: 'pem' });
  } catch {
    throw new PackKeyError('not-a-key', 'public');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new PackKeyError('wrong-type', 'public');
  return key;
}

/** The files by name, with the names that occur more than once left out and listed apart. */
function filesByName(entries: readonly ZipEntry[]): { files: ReadonlyMap<string, Uint8Array>; duplicated: ReadonlySet<string> } {
  const files = new Map<string, Uint8Array>();
  const duplicated = new Set<string>();
  for (const entry of entries) {
    if (files.has(entry.name) || duplicated.has(entry.name)) {
      files.delete(entry.name);
      duplicated.add(entry.name);
    } else {
      files.set(entry.name, entry.bytes);
    }
  }
  return { files, duplicated };
}

/** The listed names and hashes of a `SHA256SUMS`, or undefined when it is not a well-formed `sha256sum` listing of payload files. */
export function parseChecksums(bytes: Uint8Array): ReadonlyMap<string, string> | undefined {
  const text = Buffer.from(bytes).toString('utf8');
  if (text === '' || !text.endsWith('\n')) return undefined;
  const listed = new Map<string, string>();
  for (const line of text.slice(0, -1).split('\n')) {
    const match = CHECKSUM_LINE.exec(line);
    const [, hash, name] = match ?? [];
    if (hash === undefined || name === undefined || name.includes('/') || name.includes('\\') || listed.has(name) || name === PACK_FILE_NAMES.checksums || name === PACK_FILE_NAMES.signature) return undefined;
    listed.set(name, hash);
  }
  return listed;
}

interface ManifestRead {
  readonly manifest: PackManifest | undefined;
  readonly findings: readonly Finding[];
}

function readManifest(bytes: Uint8Array, present: ReadonlySet<string>, held: (name: string) => boolean): ManifestRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    return { manifest: undefined, findings: [{ code: 'manifest-invalid', file: quoteName(PACK_FILE_NAMES.manifest) }] };
  }
  if (typeof parsed === 'object' && parsed !== null && 'formatVersion' in parsed && !PACK_FORMAT_VERSIONS.some((known) => known === parsed.formatVersion)) {
    return { manifest: undefined, findings: [{ code: 'format-version-unsupported', file: quoteName(PACK_FILE_NAMES.manifest) }] };
  }
  const result = packManifestSchema.safeParse(parsed);
  if (!result.success) return { manifest: undefined, findings: [{ code: 'manifest-invalid', file: quoteName(PACK_FILE_NAMES.manifest) }] };
  const expected = [...PAYLOAD_NAMES].filter((name) => name !== PACK_FILE_NAMES.manifest && present.has(name)).sort();
  const stated = result.data.objects.map((object) => object.path).sort();
  const sameObjects = expected.length === stated.length && expected.every((name, index) => name === stated[index]);
  const findings: Finding[] = sameObjects ? [] : [{ code: 'manifest-objects-mismatch', file: quoteName(PACK_FILE_NAMES.manifest) }];
  // a manifest that calls the picture absent while the pack holds it says something untrue about the pack
  if (result.data.absent !== undefined && held(PACK_FILE_NAMES.viewImage)) findings.push({ code: 'manifest-absent-but-present', file: quoteName(PACK_FILE_NAMES.manifest) });
  return { manifest: result.data, findings };
}

const orderOf = (finding: Finding): number => FINDING_CODES.indexOf(finding.code);

/**
 * Checks a pack zip against the public key of whoever signed it. It reads no file, opens no socket and reads no environment variable: the bytes and the key text are all it is given.
 * Rejects with `PackKeyError` when the key is not an Ed25519 public key and with `PackZipError` when the bytes are not a pack zip; a zip whose entry does not match its header is a finding.
 */
export function verifyPack(bytes: Uint8Array, publicKeyPem: string): VerifyResult {
  const key = readPublicKey(publicKeyPem);
  let entries: ZipEntry[];
  try {
    entries = readZip(bytes);
  } catch (error) {
    if (error instanceof PackZipError && error.code === 'entry-damaged') return { ok: false, findings: [{ code: 'entry-damaged' }] };
    throw error;
  }
  const findings: Finding[] = [];
  const { files, duplicated } = filesByName(entries);
  for (const name of [...duplicated].sort()) findings.push({ code: 'file-duplicate', file: quoteName(name) });
  for (const entry of entries) {
    if (!KNOWN_NAMES.has(entry.name) && !findings.some((finding) => finding.code === 'file-extra' && finding.file === quoteName(entry.name))) findings.push({ code: 'file-extra', file: quoteName(entry.name) });
  }
  const isPresent = (name: string): boolean => files.has(name) || duplicated.has(name);

  const sums = files.get(PACK_FILE_NAMES.checksums);
  const listed = sums === undefined ? undefined : parseChecksums(sums);
  if (sums === undefined && !duplicated.has(PACK_FILE_NAMES.checksums)) findings.push({ code: 'file-missing', file: quoteName(PACK_FILE_NAMES.checksums) });
  if (sums !== undefined && listed === undefined) findings.push({ code: 'checksums-invalid', file: quoteName(PACK_FILE_NAMES.checksums) });
  for (const name of REQUIRED_PAYLOAD_NAMES) {
    if (!isPresent(name) && !(listed?.has(name) ?? false)) findings.push({ code: 'file-missing', file: quoteName(name) });
  }
  if (listed !== undefined) {
    for (const [name, hash] of listed) {
      const content = files.get(name);
      if (content === undefined && !duplicated.has(name)) findings.push({ code: 'file-missing', file: quoteName(name) });
      else if (content !== undefined && sha256Hex(content) !== hash) findings.push({ code: 'file-changed', file: quoteName(name) });
    }
    for (const name of PAYLOAD_NAMES) {
      if (isPresent(name) && !listed.has(name)) findings.push({ code: 'file-unlisted', file: quoteName(name) });
    }
  }

  const manifestBytes = files.get(PACK_FILE_NAMES.manifest);
  // A file the pack lacks or holds twice is already a finding; the objects list is judged against the files the pack is meant to hold.
  const meant = new Set([...files.keys(), ...duplicated, ...(listed?.keys() ?? [])]);
  const manifestRead = manifestBytes === undefined ? undefined : readManifest(manifestBytes, meant, isPresent);
  findings.push(...(manifestRead?.findings ?? []));

  const keyId = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  const stated = manifestRead?.manifest;
  const signature = files.get(PACK_FILE_NAMES.signature);
  if (signature === undefined && !duplicated.has(PACK_FILE_NAMES.signature)) findings.push({ code: 'signature-missing', file: quoteName(PACK_FILE_NAMES.signature) });
  if (stated !== undefined && stated.signingKeyId !== keyId) {
    findings.push({ code: 'wrong-key', file: quoteName(PACK_FILE_NAMES.manifest) });
  } else if (signature !== undefined && sums !== undefined && !(signature.byteLength === SIGNATURE_LENGTH && verifyPackSignature(publicKeyPem, sums, signature))) {
    findings.push({ code: 'signature-invalid', file: quoteName(PACK_FILE_NAMES.signature) });
  }

  const manifest = manifestRead?.manifest;
  if (findings.length > 0 || sums === undefined || manifest === undefined) {
    return { ok: false, findings: findings.map((finding, index) => ({ finding, index })).sort((a, b) => orderOf(a.finding) - orderOf(b.finding) || a.index - b.index).map(({ finding }) => finding) };
  }
  return {
    ok: true,
    report: {
      packSha256: sha256Hex(sums),
      packId: manifest.packId,
      capturedAtUtc: manifest.capturedAtUtc,
      signingKeyId: keyId,
      partial: manifest.completeness.partial,
      unavailableEvidenceRefs: manifest.completeness.unavailableEvidenceRefs.length,
      imagePresent: files.has(PACK_FILE_NAMES.viewImage),
    },
  };
}
