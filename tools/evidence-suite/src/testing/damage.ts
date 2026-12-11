import { generateKeyPairSync } from 'node:crypto';
import { checksumsText, type ZipEntry } from '@neburyx/ee-evidence';
import { filesOf, zipped, type RunVerifier } from './pack-tools.js';

/** One way a pack is changed, and the finding the check must report for it. */
export interface DamageCase {
  readonly name: string;
  readonly code: string;
  /** The quoted file the finding names, when it names one. */
  readonly file?: string;
  readonly exit?: number;
  readonly publicKeyPem?: string;
  readonly damage: (pack: Uint8Array) => Uint8Array;
}

const SUMS = 'SHA256SUMS';
const SIGNATURE = 'SHA256SUMS.sig';
const CONTENT_FILES = ['manifest.json', 'elements.jsonl', 'evidence.jsonl', 'queries.jsonl'] as const;

const flipLast = (bytes: Uint8Array): Uint8Array => {
  const copy = Buffer.from(bytes);
  copy[copy.length - 2] = (copy[copy.length - 2] ?? 0) ^ 0x01;
  return copy;
};

const replacing = (entries: readonly ZipEntry[], name: string, bytes: Uint8Array | string): ZipEntry[] => entries.map((entry) => (entry.name === name ? { name, bytes: typeof bytes === 'string' ? Buffer.from(bytes) : bytes } : entry));

const without = (entries: readonly ZipEntry[], name: string): ZipEntry[] => entries.filter((entry) => entry.name !== name);

/** The sums of the files of a pack as they stand, so that a change of a file does not show as one. */
const withSumsOf = (entries: readonly ZipEntry[]): ZipEntry[] => replacing(entries, SUMS, checksumsText(entries.filter((entry) => entry.name !== SUMS && entry.name !== SIGNATURE)));

const manifestOf = (entries: readonly ZipEntry[]): Record<string, unknown> =>
  JSON.parse(Buffer.from(entries.find((entry) => entry.name === 'manifest.json')?.bytes ?? '').toString('utf8')) as Record<string, unknown>;

/** The content of an entry changed inside the zip, its header left alone. */
const flippedInZip = (pack: Uint8Array, name: string): Uint8Array => {
  const content = filesOf(pack).find((entry) => entry.name === name)?.bytes ?? new Uint8Array();
  const at = Buffer.from(pack).indexOf(content);
  const copy = Buffer.from(pack);
  copy[at] = (copy[at] ?? 0) ^ 0x01;
  return copy;
};

export const otherSignerPublicKeyPem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();

export const damageCases: readonly DamageCase[] = [
  ...CONTENT_FILES.map((name): DamageCase => ({ name: `${name} changed by a byte, the zip rebuilt`, code: 'file-changed', file: name, damage: (pack) => zipped(filesOf(pack).map((entry) => (entry.name === name ? { name, bytes: flipLast(entry.bytes) } : entry))) })),
  ...CONTENT_FILES.map((name): DamageCase => ({ name: `${name} changed by a byte inside the zip`, code: 'entry-damaged', damage: (pack) => flippedInZip(pack, name) })),
  ...[...CONTENT_FILES, SUMS].map((name): DamageCase => ({ name: `${name} removed`, code: 'file-missing', file: name, damage: (pack) => zipped(without(filesOf(pack), name)) })),
  { name: `${SIGNATURE} removed`, code: 'signature-missing', file: SIGNATURE, damage: (pack) => zipped(without(filesOf(pack), SIGNATURE)) },
  { name: 'a file that is not a pack file added', code: 'file-extra', file: 'notes.txt', damage: (pack) => zipped([...filesOf(pack), { name: 'notes.txt', bytes: Buffer.from('added\n') }]) },
  { name: 'a name written twice', code: 'file-duplicate', file: 'queries.jsonl', damage: (pack) => zipped([...filesOf(pack), { name: 'queries.jsonl', bytes: Buffer.from('twice\n') }]) },
  {
    name: 'a pack file left out of the sums',
    code: 'file-unlisted',
    file: 'evidence.jsonl',
    damage: (pack) => {
      const entries = filesOf(pack);
      return zipped(replacing(entries, SUMS, checksumsText(entries.filter((entry) => entry.name !== SUMS && entry.name !== SIGNATURE && entry.name !== 'evidence.jsonl'))));
    },
  },
  { name: 'elements changed and the sums rewritten, the signature kept', code: 'signature-invalid', file: SIGNATURE, damage: (pack) => zipped(withSumsOf(replacing(filesOf(pack), 'elements.jsonl', '{}\n'))) },
  {
    name: 'the manifest edited and the sums rewritten, the signature kept',
    code: 'signature-invalid',
    file: SIGNATURE,
    damage: (pack) => {
      const entries = filesOf(pack);
      return zipped(withSumsOf(replacing(entries, 'manifest.json', JSON.stringify({ ...manifestOf(entries), investigationId: 'another-investigation' }))));
    },
  },
  {
    name: 'the manifest lists objects that differ from the files',
    code: 'manifest-objects-mismatch',
    file: 'manifest.json',
    damage: (pack) => {
      const entries = filesOf(pack);
      const manifest = manifestOf(entries);
      const objects = (manifest['objects'] as readonly unknown[]).slice(1);
      return zipped(withSumsOf(replacing(entries, 'manifest.json', JSON.stringify({ ...manifest, objects }))));
    },
  },
  {
    name: 'a picture added to a pack whose manifest says it has none, the sums rewritten',
    code: 'manifest-absent-but-present',
    file: 'manifest.json',
    damage: (pack) => zipped(withSumsOf([...filesOf(pack), { name: 'view.png', bytes: Buffer.from('a picture') }])),
  },
  { name: 'the sums are not a list of checksums', code: 'checksums-invalid', file: SUMS, damage: (pack) => zipped(replacing(filesOf(pack), SUMS, 'not a list of checksums\n')) },
  { name: 'the manifest does not fit its schema', code: 'manifest-invalid', file: 'manifest.json', damage: (pack) => zipped(withSumsOf(replacing(filesOf(pack), 'manifest.json', '{"packId":1}'))) },
  {
    name: 'the manifest states a format version the command does not know',
    code: 'format-version-unsupported',
    file: 'manifest.json',
    damage: (pack) => {
      const entries = filesOf(pack);
      return zipped(withSumsOf(replacing(entries, 'manifest.json', JSON.stringify({ ...manifestOf(entries), formatVersion: 999 }))));
    },
  },
  { name: 'checked with the public key of another signer', code: 'wrong-key', file: 'manifest.json', publicKeyPem: otherSignerPublicKeyPem, damage: (pack) => pack },
  { name: 'the signature bytes changed', code: 'signature-invalid', file: SIGNATURE, damage: (pack) => zipped(replacing(filesOf(pack), SIGNATURE, flipLast(filesOf(pack).find((entry) => entry.name === SIGNATURE)?.bytes ?? new Uint8Array()))) },
  { name: 'a truncated zip', code: 'unreadable', exit: 2, damage: (pack) => pack.subarray(0, Math.floor(pack.length / 2)) },
  { name: 'bytes that are not a zip', code: 'unreadable', exit: 2, damage: () => Buffer.from('this is not a zip file at all') },
];

const FINDING_LINE = /^ {2}([a-z-]+): (.*)$/;

/** The finding lines of a failed report as `[code, sentence]`. */
export const findingLinesOf = (stdout: string): readonly (readonly [string, string])[] => stdout.split('\n').flatMap((line) => {
  const match = FINDING_LINE.exec(line);
  return match?.[1] === undefined || match[2] === undefined ? [] : [[match[1], match[2]] as const];
});

/** Why a verifier does not catch a damage: an empty list means it exits as the case says and reports the finding the case names. */
export async function damageProblems(run: RunVerifier, pack: Uint8Array, publicKeyPem: string, damage: DamageCase): Promise<string[]> {
  const verdict = await run(damage.damage(pack), damage.publicKeyPem ?? publicKeyPem);
  const problems: string[] = [];
  if (verdict.exit !== (damage.exit ?? 1)) problems.push(`exit ${String(verdict.exit)}, not ${String(damage.exit ?? 1)}`);
  if (verdict.stdout.startsWith('PASS')) problems.push('reported as passed');
  if (damage.code !== 'unreadable') {
    const found = findingLinesOf(verdict.stdout).find(([code, sentence]) => code === damage.code && (damage.file === undefined || sentence.includes(`"${damage.file}"`)));
    if (found === undefined) problems.push(`no ${damage.code} finding${damage.file === undefined ? '' : ` naming ${damage.file}`}`);
  }
  return problems;
}

/** Findings that say the same thing once the file name is left out, as `[first, second]` code pairs. */
export function sharedSentences(seen: ReadonlyMap<string, string>): (readonly [string, string])[] {
  const pairs: (readonly [string, string])[] = [];
  const entries = [...seen.entries()].map(([code, sentence]) => [code, sentence.replace(/"[^"]*"/g, 'FILE')] as const);
  for (const [index, [code, sentence]] of entries.entries()) for (const [other, otherSentence] of entries.slice(index + 1)) if (sentence === otherSentence) pairs.push([code, other]);
  return pairs;
}
