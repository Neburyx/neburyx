import { GENESIS_PREV_SEAL_HASH, sealHash } from './seal-hash.js';
import { MAX_TIME_MICROS } from './time-forms.js';
import type { Finding, FindingCode } from './verify-findings.js';

const HASH_BYTES = 32;
const SIGNATURE_BYTES = 64;
const MAX_EVENT_COUNT = 2_147_483_647;
const MAX_SEQ = 9_223_372_036_854_775_807n;
export { MAX_TIME_MICROS };

/** A seal row as stored, with the times as whole microseconds; a time the database could not give as a number, and a binary value of the wrong length, are null (a signature of the wrong length is empty). */
export interface StoredSeal {
  readonly seq: bigint;
  readonly windowStartMicros: bigint | null;
  readonly windowEndMicros: bigint | null;
  readonly eventCount: number | null;
  readonly eventsHash: Buffer | null;
  readonly prevSealHash: Buffer | null;
  readonly sealHash: Buffer | null;
  readonly signature: Buffer | null;
  readonly sealedAtMicros: bigint | null;
}

/** What the seal before a range must give for the range to be chained to it. */
export interface ChainLink {
  readonly seq: bigint;
  readonly sealHash: Buffer;
  readonly windowEndMicros: bigint;
}

/** A seal whose fields are all present and can be hashed. */
export interface SoundSeal {
  readonly seq: bigint;
  readonly windowStartMicros: bigint;
  readonly windowEndMicros: bigint;
  readonly eventCount: number;
  readonly eventsHash: Buffer;
  readonly prevSealHash: Buffer;
  readonly sealHash: Buffer;
  readonly signature: Buffer | null;
  readonly sealedAtMicros: bigint;
}

export interface ChainChecker {
  /** One seal, given in order of `seq`: the seal as a sound one (undefined when no sealer could have written it) and the findings of the chain; none when the seal is as the chain requires. */
  check(seal: StoredSeal): { readonly sound: SoundSeal | undefined; readonly findings: readonly Finding[] };
}

type PlainCode = Exclude<FindingCode, 'events-changed' | 'events-missing' | 'events-added' | 'events-before-chain'>;

export function windowOf(seal: StoredSeal, code: PlainCode): Finding {
  return { code, seq: seal.seq, windowStartMicros: seal.windowStartMicros, windowEndMicros: seal.windowEndMicros };
}

const isHash = (value: Buffer | null): value is Buffer => value !== null && value.length === HASH_BYTES;
const isTime = (micros: bigint | null): micros is bigint => micros !== null && micros >= 0n && micros < MAX_TIME_MICROS;

/** The seal as a sound one, or undefined when no sealer could have written it. */
export function soundOf(seal: StoredSeal): SoundSeal | undefined {
  const { windowStartMicros: start, windowEndMicros: end, eventCount: count, eventsHash, prevSealHash, sealHash: stored, signature, sealedAtMicros } = seal;
  if (seal.seq < 1n || seal.seq > MAX_SEQ || !isTime(start) || !isTime(end) || !isTime(sealedAtMicros) || count === null) return undefined;
  if (end <= start || count < 0 || count > MAX_EVENT_COUNT) return undefined;
  if (!isHash(eventsHash) || !isHash(prevSealHash) || !isHash(stored)) return undefined;
  if (signature !== null && signature.length !== SIGNATURE_BYTES) return undefined;
  return { seq: seal.seq, windowStartMicros: start, windowEndMicros: end, eventCount: count, eventsHash, prevSealHash, sealHash: stored, signature, sealedAtMicros };
}

/** The seal before a range as a link: only the fields that tie the next seal to it are required, so an unrelated bad field of it does not refuse the range. */
export function linkOf(seal: StoredSeal): ChainLink | undefined {
  if (seal.seq < 1n || seal.seq > MAX_SEQ || !isHash(seal.sealHash) || !isTime(seal.windowEndMicros)) return undefined;
  return { seq: seal.seq, sealHash: seal.sealHash, windowEndMicros: seal.windowEndMicros };
}

/**
 * Checks seal rows one at a time against the chain: the fields can be hashed, the sequence has no gap, the window starts where the one before ended, the previous hash is the one stored before, and the stored hash is the hash of the row's own fields.
 * It keeps only the last row. Without `before` the first row must be seal 1. Given the database's time `nowMicros`, a seal whose window has not ended by then, or that was sealed before its window ended, is premature: no sealer writes one.
 */
export function createChainChecker(before: ChainLink | null, nowMicros: bigint | null): ChainChecker {
  let previous: ChainLink | null = before;
  return {
    check: (seal) => {
      const sound = soundOf(seal);
      if (sound === undefined) return { sound, findings: [windowOf(seal, 'seal-malformed')] };
      const findings: Finding[] = [];
      if ((nowMicros !== null && sound.windowEndMicros > nowMicros) || sound.sealedAtMicros < sound.windowEndMicros) findings.push(windowOf(seal, 'seal-premature'));
      const expected = previous === null ? 1n : previous.seq + 1n;
      if (sound.seq !== expected) {
        findings.push({ code: 'seal-missing', seq: expected, windowStartMicros: null, windowEndMicros: null });
      } else {
        const link = previous === null ? GENESIS_PREV_SEAL_HASH : previous.sealHash;
        if (!sound.prevSealHash.equals(link)) findings.push(windowOf(seal, 'chain-broken'));
        if (previous !== null && previous.windowEndMicros !== sound.windowStartMicros) findings.push(windowOf(seal, 'window-gap'));
      }
      const recomputed = sealHash({ prevSealHash: sound.prevSealHash, seq: sound.seq, windowStartMicros: sound.windowStartMicros, windowEndMicros: sound.windowEndMicros, eventCount: sound.eventCount, eventsHash: sound.eventsHash });
      if (!recomputed.equals(sound.sealHash)) findings.push(windowOf(seal, 'seal-changed'));
      previous = { seq: sound.seq, sealHash: sound.sealHash, windowEndMicros: sound.windowEndMicros };
      return { sound, findings };
    },
  };
}
