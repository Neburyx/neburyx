import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { microsOfTimeForm } from './time-forms.js';
import { windowOf, type SoundSeal, type StoredSeal } from './seal-chain.js';
import { AuditVerifyError, type Finding } from './verify-findings.js';

export const MAX_LOG_LINE_BYTES = 64 * 1024;
export const MAX_LOG_FILES = 16;
/** The most seals the logs of one check may name; a seal is five minutes of a trail, so this is about 19 years. */
export const MAX_ANCHORED_SEALS = 2_000_000;

const ANCHOR_EVENT = 'audit.seal';
const SEAL_HASH_TEXT = /^[0-9a-f]{64}$/u;
const NEWLINE = 10;
/** Different lines for one seal that a check keeps: two already say that a chain was written again, and a log with more than this is refused. */
export const MAX_LINES_PER_SEAL = 8;
const READ_ONLY_WITHOUT_BLOCKING = constants.O_RDONLY | constants.O_NONBLOCK;

interface LoggedSeal {
  readonly hash: string;
  readonly windowEndMicros: bigint;
}

/** What the logs said about the seals written. */
export interface AnchorIndex {
  /** The different hashes logged for a seal, in hex: more than one means that the seal was written again, or that a line was made up. */
  hashesOf(seq: bigint): readonly string[];
  /** The different lines logged for a seal, each with its hash and window end. */
  linesOf(seq: bigint): readonly LoggedSeal[];
  /** The lowest seq outside the seals that were read (`selected`: the first and last seq of a range that was read; null for none) that the logs name with a window end after `fromMicros` and by `toMicros`: a seal the range should hold and does not. */
  firstOutside(selected: { readonly first: bigint; readonly last: bigint } | null, fromMicros: bigint | undefined, toMicros: bigint | undefined): bigint | undefined;
}

export interface AnchorIndexBuilder extends AnchorIndex {
  /** Keeps the line when it is an anchor; any other line is ignored. A line may start with text before its first `{`, as a compose log has. */
  addLine(line: string): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readAnchor(line: string): { seq: bigint; logged: LoggedSeal } | undefined {
  const open = line.indexOf('{');
  if (open === -1) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line.slice(open));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const { event, seq, sealHash, windowEnd } = parsed;
  if (event !== ANCHOR_EVENT || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) return undefined;
  if (typeof sealHash !== 'string' || !SEAL_HASH_TEXT.test(sealHash) || typeof windowEnd !== 'string') return undefined;
  const windowEndMicros = microsOfTimeForm(windowEnd);
  return windowEndMicros === undefined || windowEndMicros < 0n ? undefined : { seq: BigInt(seq), logged: { hash: sealHash, windowEndMicros } };
}

const inRange = (micros: bigint, fromMicros: bigint | undefined, toMicros: bigint | undefined): boolean => (fromMicros === undefined || micros > fromMicros) && (toMicros === undefined || micros <= toMicros);

export function createAnchorIndex(maxSeals: number = MAX_ANCHORED_SEALS): AnchorIndexBuilder {
  const seals = new Map<bigint, LoggedSeal[]>();
  return {
    addLine(line) {
      if (Buffer.byteLength(line) > MAX_LOG_LINE_BYTES) return;
      const anchor = readAnchor(line);
      if (anchor === undefined) return;
      const kept = seals.get(anchor.seq);
      if (kept === undefined) {
        if (seals.size >= maxSeals) throw new AuditVerifyError('LOG_TOO_LARGE');
        seals.set(anchor.seq, [anchor.logged]);
      } else if (!kept.some((known) => known.hash === anchor.logged.hash && known.windowEndMicros === anchor.logged.windowEndMicros)) {
        if (kept.length >= MAX_LINES_PER_SEAL) throw new AuditVerifyError('LOG_TOO_LARGE');
        kept.push(anchor.logged);
      }
    },
    hashesOf: (seq) => [...new Set((seals.get(seq) ?? []).map((logged) => logged.hash))].sort(),
    linesOf: (seq) => seals.get(seq) ?? [],
    firstOutside(selected, fromMicros, toMicros) {
      let first: bigint | undefined;
      for (const [seq, kept] of seals) {
        if ((selected !== null && seq >= selected.first && seq <= selected.last) || (first !== undefined && seq >= first)) continue;
        if (kept.some((logged) => inRange(logged.windowEndMicros, fromMicros, toMicros))) first = seq;
      }
      return first;
    },
  };
}

async function readLines(handle: FileHandle, index: AnchorIndexBuilder): Promise<void> {
  if (!(await handle.stat()).isFile()) throw new AuditVerifyError('LOG_UNREADABLE');
  let pending: Buffer[] = [];
  let size = 0;
  let skipping = false;
  const finishLine = (): void => {
    if (!skipping && size > 0) index.addLine(Buffer.concat(pending).toString('utf8'));
    pending = [];
    size = 0;
    skipping = false;
  };
  for await (const chunk of handle.createReadStream({ autoClose: false })) {
    if (!Buffer.isBuffer(chunk)) throw new AuditVerifyError('LOG_UNREADABLE');
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(NEWLINE, start);
      const piece = chunk.subarray(start, newline === -1 ? chunk.length : newline);
      if (!skipping) {
        size += piece.length;
        if (size > MAX_LOG_LINE_BYTES) {
          skipping = true;
          pending = [];
        } else {
          pending.push(piece);
        }
      }
      if (newline === -1) break;
      finishLine();
      start = newline + 1;
    }
  }
  finishLine();
}

/** Reads a regular file line by line, holding no more than one line of it; a file that cannot be read is a fixed error and names no path. A compressed file is not decoded, and so holds no anchor. */
export async function readAnchorFile(path: string, index: AnchorIndexBuilder): Promise<void> {
  let handle: FileHandle | undefined;
  let failure: unknown;
  try {
    handle = await open(path, READ_ONLY_WITHOUT_BLOCKING);
    await readLines(handle, index);
  } catch (error) {
    failure = error;
  }
  try {
    await handle?.close();
  } catch {
    failure ??= new AuditVerifyError('LOG_UNREADABLE');
  }
  if (failure !== undefined) throw failure instanceof AuditVerifyError ? failure : new AuditVerifyError('LOG_UNREADABLE');
}

/** With logs given, a seal must have been logged once, with the hash and the window end it has now: any other line for its position, and any different line, is a mismatch. */
export function anchorFinding(stored: StoredSeal, seal: SoundSeal, anchors: AnchorIndex): readonly Finding[] {
  const [logged, ...others] = anchors.linesOf(seal.seq);
  if (logged === undefined) return [windowOf(stored, 'anchor-missing')];
  const matches = others.length === 0 && logged.hash === seal.sealHash.toString('hex') && logged.windowEndMicros === seal.windowEndMicros;
  return matches ? [] : [windowOf(stored, 'anchor-mismatch')];
}
