import { readFile, stat } from 'node:fs/promises';
import { PACK_NOTICE } from '@neburyx/contracts';
import { PackKeyError } from './signer.js';
import { quoteName, verifyPack, type Finding, type FindingCode, type PackReport } from './verify-pack.js';
import { PackZipError } from './zip.js';

export const VERIFY_PACK_USAGE = 'usage: neburyx verify-pack <pack-file> --public-key <key-file>\n';

const EXIT_PASS = 0;
const EXIT_FAIL = 1;
const EXIT_UNREADABLE = 2;

const PUBLIC_KEY_FLAG = '--public-key';

export interface VerifyPackIo {
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
}

/** Reads one file whole; rejects when it is not a readable regular file. */
export type ReadFile = (path: string) => Promise<Uint8Array>;

const readRegularFile: ReadFile = async (path) => {
  if (!(await stat(path)).isFile()) throw new Error('not a regular file');
  return readFile(path);
};

const SENTENCES: Record<FindingCode, (file: string) => string> = {
  'entry-damaged': () => 'an entry of the zip does not match its header',
  'file-duplicate': (file) => `${file} appears more than once in the zip`,
  'file-extra': (file) => `${file} is not a file of a pack`,
  'file-missing': (file) => `${file} is missing`,
  'file-unlisted': (file) => `${file} is not listed in SHA256SUMS`,
  'file-changed': (file) => `${file} does not match its checksum in SHA256SUMS`,
  'checksums-invalid': (file) => `${file} is not a list of checksums of the pack files`,
  'format-version-unsupported': (file) => `${file} states a format version this command does not know`,
  'manifest-invalid': (file) => `${file} does not fit the manifest of a pack`,
  'manifest-objects-mismatch': (file) => `${file} lists objects that differ from the files of the pack`,
  'manifest-absent-but-present': (file) => `${file} says the picture is absent, and the pack holds it`,
  'signature-missing': (file) => `${file} is missing`,
  'signature-invalid': (file) => `${file} is not a signature of SHA256SUMS by the given key`,
  'wrong-key': (file) => `${file} was not made by the given key`,
};

const findingLine = (finding: Finding): string => `  ${finding.code}: ${SENTENCES[finding.code](finding.file ?? 'the pack')}\n`;

const passText = (report: PackReport): string =>
  [
    'PASS',
    `pack hash: ${report.packSha256}`,
    `pack id: ${quoteName(report.packId)}`,
    `captured at: ${quoteName(report.capturedAtUtc)}`,
    `signing key id: ${report.signingKeyId}`,
    report.partial ? `capture: partial, ${report.unavailableEvidenceRefs} evidence references unavailable` : `capture: complete, ${report.unavailableEvidenceRefs} evidence references unavailable`,
    `view image: ${report.imagePresent ? 'present' : 'absent'}`,
    PACK_NOTICE,
    '',
  ].join('\n');

interface Arguments {
  readonly packFile: string;
  readonly keyFile: string;
}

const isValue = (value: string | undefined): value is string => value !== undefined && value !== '' && !value.startsWith('--');

/** `<pack-file> --public-key <key-file>`, the flag before or after the file; undefined for anything else: a missing, repeated or unknown argument or an extra one. */
export function parseVerifyPackArgs(args: readonly string[]): Arguments | undefined {
  const [first, second, third, ...rest] = args;
  if (rest.length > 0) return undefined;
  if (first === PUBLIC_KEY_FLAG && isValue(second) && isValue(third)) return { packFile: third, keyFile: second };
  if (isValue(first) && second === PUBLIC_KEY_FLAG && isValue(third)) return { packFile: first, keyFile: third };
  return undefined;
}

async function readInput(read: ReadFile, path: string): Promise<Uint8Array | undefined> {
  try {
    return await read(path);
  } catch {
    return undefined;
  }
}

/** Checks a pack file against a public key file and reports it; exit `0` passes, `1` is damage, `2` is an input that could not be read or a wrong command line. It reads the two files named and nothing else. */
export async function runVerifyPackCommand(args: readonly string[], io: VerifyPackIo, read: ReadFile = readRegularFile): Promise<number> {
  const parsed = parseVerifyPackArgs(args);
  if (parsed === undefined) {
    io.stderr.write(VERIFY_PACK_USAGE);
    return EXIT_UNREADABLE;
  }
  const keyBytes = await readInput(read, parsed.keyFile);
  if (keyBytes === undefined) {
    io.stderr.write('the public key file cannot be read: it is missing, not a regular file or not readable\n');
    return EXIT_UNREADABLE;
  }
  const packBytes = await readInput(read, parsed.packFile);
  if (packBytes === undefined) {
    io.stderr.write('the pack file cannot be read: it is missing, not a regular file or not readable\n');
    return EXIT_UNREADABLE;
  }
  try {
    const result = verifyPack(packBytes, Buffer.from(keyBytes).toString('utf8'));
    if (result.ok) {
      io.stdout.write(passText(result.report));
      return EXIT_PASS;
    }
    io.stdout.write(`FAIL\n${result.findings.map(findingLine).join('')}`);
    return EXIT_FAIL;
  } catch (error) {
    if (error instanceof PackKeyError) io.stderr.write('the public key file does not hold an Ed25519 public key in PEM form\n');
    else if (error instanceof PackZipError) io.stderr.write('the pack file is not a pack zip\n');
    else throw error;
    return EXIT_UNREADABLE;
  }
}
