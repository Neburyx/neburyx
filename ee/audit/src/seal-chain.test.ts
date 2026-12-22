import { describe, expect, it } from 'vitest';
import { GENESIS_PREV_SEAL_HASH, eventsHash, sealHash } from './seal-hash.js';
import { MAX_TIME_MICROS, createChainChecker, linkOf, soundOf, type ChainLink, type StoredSeal } from './seal-chain.js';
import type { Finding } from './verify-findings.js';

const WINDOW = 300_000_000n;
const START = 1_772_323_200_000_000n;

interface Row extends StoredSeal {
  readonly windowStartMicros: bigint;
  readonly windowEndMicros: bigint;
  readonly eventCount: number;
  readonly eventsHash: Buffer;
  readonly prevSealHash: Buffer;
  readonly sealHash: Buffer;
}

function chain(length: number): Row[] {
  const seals: Row[] = [];
  let previous = GENESIS_PREV_SEAL_HASH;
  for (let index = 0; index < length; index += 1) {
    const seq = BigInt(index + 1);
    const windowStartMicros = START + BigInt(index) * WINDOW;
    const windowEndMicros = windowStartMicros + WINDOW;
    const eventCount = index % 3;
    const events = eventsHash([`window-${index}`]);
    const stored = sealHash({ prevSealHash: previous, seq, windowStartMicros, windowEndMicros, eventCount, eventsHash: events });
    seals.push({ seq, windowStartMicros, windowEndMicros, eventCount, eventsHash: events, prevSealHash: previous, sealHash: stored, signature: null, sealedAtMicros: windowEndMicros + 1_000_000n });
    previous = stored;
  }
  return seals;
}

function at(seals: readonly Row[], index: number): Row {
  const seal = seals[index];
  if (seal === undefined) throw new Error(`no seal at ${index}`);
  return seal;
}

const codes = (findings: readonly Finding[]): string[] => findings.map((finding) => finding.code);

function run(seals: readonly StoredSeal[], before: ChainLink | null = null, now: bigint | null = null): Finding[][] {
  const checker = createChainChecker(before, now);
  return seals.map((seal) => [...checker.check(seal).findings]);
}

const alter = (seal: StoredSeal, change: Partial<StoredSeal>): StoredSeal => ({ ...seal, ...change });
const flipped = (hash: Buffer): Buffer => Buffer.from(hash.map((byte, index) => (index === 0 ? byte ^ 1 : byte)));

describe('the chain of stored seals', () => {
  it('has no finding for an untouched chain from seal 1, and gives each seal as a sound one', () => {
    const seals = chain(6);
    expect(run(seals).flat()).toEqual([]);
    const checker = createChainChecker(null, null);
    expect(checker.check(at(seals, 0)).sound?.seq).toBe(1n);
  });

  describe('a row that cannot be a seal', () => {
    const first = at(chain(1), 0);
    it.each<[string, Partial<StoredSeal>]>([
      ['a previous hash of the wrong length', { prevSealHash: null }],
      ['an events hash of the wrong length', { eventsHash: null }],
      ['a seal hash of the wrong length', { sealHash: Buffer.alloc(0) }],
      ['a seq below 1', { seq: 0n }],
      ['a window that ends where it starts', { windowEndMicros: START }],
      ['a window before 1970', { windowStartMicros: -1n, windowEndMicros: 5n }],
      ['a window end too large to be a date', { windowEndMicros: MAX_TIME_MICROS }],
      ['a sealing time too large to be a date', { sealedAtMicros: MAX_TIME_MICROS }],
      ['a negative count', { eventCount: -1 }],
      ['a count above the limit', { eventCount: 2_147_483_648 }],
      ['a signature that is not 64 bytes', { signature: Buffer.alloc(63) }],
      ['a signature of one byte, which is what a signature of the wrong length is read as', { signature: Buffer.alloc(1) }],
      ['a time the database could not give as a number', { windowStartMicros: null }],
      ['a sealing time the database could not give as a number', { sealedAtMicros: null }],
    ])('is seal-malformed for %s, and no other check is made on it', (_name, change) => {
      const { sound, findings } = createChainChecker(null, null).check(alter(first, change));
      expect(sound).toBeUndefined();
      expect(codes(findings)).toEqual(['seal-malformed']);
    });
  });

  describe('a seal that was altered', () => {
    const seals = chain(4);
    it.each<[string, (seal: Row) => StoredSeal]>([
      ['event_count', (seal) => alter(seal, { eventCount: seal.eventCount + 1 })],
      ['events_hash', (seal) => alter(seal, { eventsHash: flipped(seal.eventsHash) })],
      ['window_start by one microsecond', (seal) => alter(seal, { windowStartMicros: seal.windowStartMicros + 1n })],
      ['window_end by one microsecond', (seal) => alter(seal, { windowEndMicros: seal.windowEndMicros + 1n })],
      ['the stored hash itself', (seal) => alter(seal, { sealHash: flipped(seal.sealHash) })],
    ])('is seal-changed when %s was altered', (_name, change) => {
      const copy: StoredSeal[] = [...seals];
      copy[1] = change(at(seals, 1));
      const result = run(copy);
      expect(result.map(codes)[1]).toContain('seal-changed');
      expect(result[0]).toEqual([]);
    });

    it('is seal-changed with a chain-broken beside it when prev_seal_hash was altered', () => {
      const copy: StoredSeal[] = [...seals];
      copy[1] = alter(at(seals, 1), { prevSealHash: flipped(at(seals, 1).prevSealHash) });
      expect(codes(run(copy)[1] ?? [])).toEqual(['chain-broken', 'seal-changed']);
    });

    it('is seal-missing for the place it should be at, and seal-changed, when seq was altered', () => {
      const last = at(seals, 3);
      const copy: StoredSeal[] = [at(seals, 0), at(seals, 1), at(seals, 2), alter(last, { seq: 40n })];
      expect((run(copy)[3] ?? []).map((finding) => [finding.code, finding.seq])).toEqual([
        ['seal-missing', 4n],
        ['seal-changed', 40n],
      ]);
    });

    it('names the seal and its window, and holds no hash', () => {
      const copy: StoredSeal[] = [...seals];
      copy[2] = alter(at(seals, 2), { eventCount: 99 });
      const [finding] = run(copy)[2] ?? [];
      expect(finding).toEqual({ code: 'seal-changed', seq: 3n, windowStartMicros: at(seals, 2).windowStartMicros, windowEndMicros: at(seals, 2).windowEndMicros });
    });
  });

  describe('the order of the rows', () => {
    const seals = chain(5);
    it('reports a removed seal in the middle with the first seq that is gone, and no window, which is not known', () => {
      const result = run([at(seals, 0), at(seals, 1), at(seals, 3), at(seals, 4)]);
      expect(result[2]).toEqual([{ code: 'seal-missing', seq: 3n, windowStartMicros: null, windowEndMicros: null }]);
      expect(result[3]).toEqual([]);
    });

    it('reports a gap in the windows and an overlap', () => {
      const gap: StoredSeal[] = [...seals];
      gap[2] = alter(at(seals, 2), { windowStartMicros: at(seals, 2).windowStartMicros + 1n });
      expect(codes(run(gap)[2] ?? [])).toEqual(['window-gap', 'seal-changed']);
      const overlap: StoredSeal[] = [...seals];
      overlap[2] = alter(at(seals, 2), { windowStartMicros: at(seals, 2).windowStartMicros - 1n });
      expect(codes(run(overlap)[2] ?? [])).toEqual(['window-gap', 'seal-changed']);
    });

    it('reports a previous hash that is not the stored hash of the row before', () => {
      const wrong: StoredSeal[] = [...seals];
      wrong[3] = alter(at(seals, 3), { prevSealHash: at(seals, 0).sealHash });
      expect(codes(run(wrong)[3] ?? [])).toEqual(['chain-broken', 'seal-changed']);
    });
  });

  describe('the first row', () => {
    const seals = chain(4);
    it('must be seal 1 with 32 zero bytes before it', () => {
      const first = alter(at(seals, 0), { prevSealHash: Buffer.alloc(32, 1) });
      expect(codes(run([first])[0] ?? [])).toEqual(['chain-broken', 'seal-changed']);
    });

    it('is seal-missing for seq 1 when the table starts above 1 and no earlier seal was given, however many seals are gone', () => {
      const findings = run([at(seals, 3)])[0] ?? [];
      expect(findings.map((finding) => [finding.code, finding.seq])).toEqual([['seal-missing', 1n]]);
    });

    it('is chained to the stored hash of the seal before it when that seal was given', () => {
      const before: ChainLink = { seq: 2n, sealHash: at(seals, 1).sealHash, windowEndMicros: at(seals, 1).windowEndMicros };
      expect(run([at(seals, 2), at(seals, 3)], before).flat()).toEqual([]);
      const wrong: ChainLink = { ...before, sealHash: flipped(before.sealHash) };
      expect(codes(run([at(seals, 2)], wrong)[0] ?? [])).toEqual(['chain-broken']);
      const moved: ChainLink = { ...before, windowEndMicros: before.windowEndMicros - 1n };
      expect(codes(run([at(seals, 2)], moved)[0] ?? [])).toEqual(['window-gap']);
    });
  });

  describe('the seal before a range', () => {
    const seal = at(chain(3), 1);
    it('is a link when the fields that tie the next seal to it are sound, whatever its other fields are', () => {
      expect(linkOf(seal)).toEqual({ seq: 2n, sealHash: seal.sealHash, windowEndMicros: seal.windowEndMicros });
      expect(linkOf(alter(seal, { eventCount: -5, signature: Buffer.alloc(3), eventsHash: null, prevSealHash: null, windowStartMicros: null, sealedAtMicros: null }))).toBeDefined();
    });

    it.each<[string, Partial<StoredSeal>]>([
      ['a hash that is not 32 bytes', { sealHash: null }],
      ['no window end', { windowEndMicros: null }],
      ['a window end that is not a date', { windowEndMicros: MAX_TIME_MICROS }],
      ['a seq below 1', { seq: 0n }],
    ])('is no link with %s', (_name, change) => {
      expect(linkOf(alter(seal, change))).toBeUndefined();
      expect(soundOf(alter(seal, change))).toBeUndefined();
    });
  });

  describe('a seal that no sealer could have written yet', () => {
    const seals = chain(3);
    const endOfSecond = at(seals, 1).windowEndMicros;

    it('is seal-premature when its window has not ended by the database time', () => {
      const checker = createChainChecker(null, endOfSecond - 1n);
      expect(checker.check(at(seals, 0)).findings).toEqual([]);
      expect(codes(checker.check(at(seals, 1)).findings)).toEqual(['seal-premature']);
    });

    it('is not premature when its window ends exactly at the database time', () => {
      const checker = createChainChecker(null, endOfSecond);
      expect(checker.check(at(seals, 0)).findings).toEqual([]);
      expect(checker.check(at(seals, 1)).findings).toEqual([]);
    });

    it('is seal-premature when it was sealed before its window ended, with the chain still checked', () => {
      const early = alter(at(seals, 0), { sealedAtMicros: at(seals, 0).windowEndMicros - 1n });
      expect(codes(createChainChecker(null, endOfSecond).check(early).findings)).toEqual(['seal-premature']);
    });
  });

  it('reports every finding of one row, in the order of the list', () => {
    const seals = chain(4);
    const row = alter(at(seals, 2), { prevSealHash: Buffer.alloc(32, 7), windowStartMicros: at(seals, 2).windowStartMicros + 5n });
    expect(codes(run([at(seals, 0), at(seals, 1), row])[2] ?? [])).toEqual(['chain-broken', 'window-gap', 'seal-changed']);
  });

  it('keeps only the last row, however long the chain', () => {
    const checker = createChainChecker(null, null);
    let found = 0;
    for (const seal of chain(2000)) found += checker.check(seal).findings.length;
    expect(found).toBe(0);
  });
});
