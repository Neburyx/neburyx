import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { checkScreeningList, parseScreeningList, type ScreeningList } from '@neburyx-kit/screening';
import { parseApproval, type ApprovedEntry } from './approval.js';
import { WatchlistError } from './error.js';
import { APPROVAL_FILE_NAME, MAX_APPROVAL_FILE_BYTES, MAX_LIST_FILE_BYTES } from './limits.js';
import { createWatchlistRegistry, type LoadedWatchlist, type WatchlistRegistry } from './registry.js';

export interface LoadedWatchlists {
  readonly registry: WatchlistRegistry;
  /** Files in the folder that the approval file does not name; they are never read. */
  readonly ignoredFiles: number;
}

const LIBRARY_CODES = ['invalid-shape', 'too-many-entries', 'too-many-values', 'value-too-long', 'duplicate-entry', 'empty-normalized-value'] as const;

export type ReadOutcome = { readonly status: 'read'; readonly bytes: Buffer } | { readonly status: 'absent' } | { readonly status: 'not-a-file' } | { readonly status: 'unreadable' } | { readonly status: 'too-large' };

/** Reads a regular file of at most `limit` bytes without following a link; the size is checked on the open file before any byte is read. A link or any other kind of file is `not-a-file`, and only a name that does not exist is `absent`. */
export function readBounded(path: string, limit: number): ReadOutcome {
  let descriptor: number;
  try {
    // O_NONBLOCK: opening a named pipe would otherwise wait for a writer before the file type is checked
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    if (code === 'ENOENT') return { status: 'absent' };
    return { status: code === 'ELOOP' ? 'not-a-file' : 'unreadable' };
  }
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) return { status: 'not-a-file' };
    if (stat.size > limit) return { status: 'too-large' };
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(descriptor, bytes, length, bytes.length - length, length);
      if (read === 0) break;
      length += read;
    }
    return length > stat.size ? { status: 'too-large' } : { status: 'read', bytes: bytes.subarray(0, length) };
  } catch {
    return { status: 'unreadable' };
  } finally {
    closeSync(descriptor);
  }
}

function readOrRefuse(folder: string, file: string, limit: number): Buffer {
  const outcome = readBounded(join(folder, file), limit);
  if (outcome.status === 'read') return outcome.bytes;
  if (outcome.status === 'absent' || outcome.status === 'not-a-file') throw new WatchlistError('file-missing', `${file} is named in ${APPROVAL_FILE_NAME} but is not a file in the folder`);
  if (outcome.status === 'too-large') throw new WatchlistError('file-too-large', `${file} is larger than ${limit} bytes`);
  throw new WatchlistError('file-unreadable', `${file} cannot be read by this process`);
}

function parseList(file: string, bytes: Buffer): ScreeningList {
  let data: unknown;
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new WatchlistError('invalid-shape', `${file} is refused: invalid-shape at ${ROOT_PLACE} (not valid JSON)`);
  }
  const parsed = parseScreeningList(data);
  if (!parsed.ok) {
    const [first] = parsed.issues;
    throw new WatchlistError(libraryCode(first?.code), `${file} is refused: ${first?.code ?? 'invalid-shape'} at ${placeOf(first?.path)}`);
  }
  const [problem] = checkScreeningList(parsed.value);
  if (problem !== undefined) throw new WatchlistError(libraryCode(problem.code), `${file} is refused: ${problem.code} at ${placeOf(problem.path)}`);
  return parsed.value;
}

const ROOT_PLACE = '$';
const placeOf = (path: string | undefined): string => (path === undefined || path === '' ? ROOT_PLACE : path);

function libraryCode(code: string | undefined): (typeof LIBRARY_CODES)[number] {
  return LIBRARY_CODES.find((known) => known === code) ?? 'invalid-shape';
}

function loadApproved(folder: string, entry: ApprovedEntry): LoadedWatchlist {
  const bytes = readOrRefuse(folder, entry.file, MAX_LIST_FILE_BYTES);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== entry.sha256) throw new WatchlistError('checksum-mismatch', `${entry.file} does not match the SHA-256 in ${APPROVAL_FILE_NAME}; set the checksum of the file you mean to approve`);
  return { list: parseList(entry.file, bytes), sha256 };
}

function readApproval(folder: string): readonly ApprovedEntry[] {
  const outcome = readBounded(join(folder, APPROVAL_FILE_NAME), MAX_APPROVAL_FILE_BYTES);
  if (outcome.status === 'absent') return [];
  if (outcome.status === 'not-a-file') throw new WatchlistError('file-unreadable', `${APPROVAL_FILE_NAME} is a link or not a regular file`);
  if (outcome.status === 'too-large') throw new WatchlistError('file-too-large', `${APPROVAL_FILE_NAME} is larger than ${MAX_APPROVAL_FILE_BYTES} bytes`);
  if (outcome.status === 'unreadable') throw new WatchlistError('file-unreadable', `${APPROVAL_FILE_NAME} cannot be read by this process`);
  return parseApproval(outcome.bytes.toString('utf8'));
}

function countIgnored(folder: string, approved: readonly ApprovedEntry[]): number {
  const named = new Set([APPROVAL_FILE_NAME, ...approved.map((entry) => entry.file)]);
  try {
    return readdirSync(folder, { withFileTypes: true }).filter((entry) => !entry.isDirectory() && !named.has(entry.name)).length;
  } catch {
    throw new WatchlistError('file-unreadable', 'the folder cannot be listed by this process');
  }
}

/** Reads the operator's watchlists folder once: the approval file, then each approved list, checked against its SHA-256 and the library's rules. Any fault refuses the whole load. */
export function loadWatchlists(folder: string, now: () => Date = () => new Date()): LoadedWatchlists {
  const approved = readApproval(folder);
  const loaded = approved.map((entry) => loadApproved(folder, entry));
  const seen = new Set<string>();
  for (const { list } of loaded) {
    if (seen.has(list.listId)) throw new WatchlistError('duplicate-list-id', `two approved files hold the list ID ${list.listId}; approve one of them`);
    seen.add(list.listId);
  }
  return { registry: createWatchlistRegistry(loaded, now()), ignoredFiles: countIgnored(folder, approved) };
}
