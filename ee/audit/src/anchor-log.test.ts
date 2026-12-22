import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { MAX_LINES_PER_SEAL, MAX_LOG_LINE_BYTES, anchorFinding, createAnchorIndex, readAnchorFile } from './anchor-log.js';
import { isoOfMicros } from './event-lines.js';
import { microsOfTimeForm } from './time-forms.js';
import { soundOf, type StoredSeal } from './seal-chain.js';
import { AuditVerifyError } from './verify-findings.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const anchor = (seq: unknown, hash: unknown = HASH_A, windowEnd: unknown = '2026-03-01T00:05:00.000000Z', event: unknown = 'audit.seal'): string => JSON.stringify({ level: 30, time: 1, event, seq, sealHash: hash, windowEnd, msg: 'audit seal written' });
const at = (text: string): bigint | undefined => microsOfTimeForm(text);

const folder = mkdtempSync(join(tmpdir(), 'anchor-log-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('an anchor line', () => {
  it('is kept with its hash and read from the first brace, so a prefix before the JSON is allowed', () => {
    const index = createAnchorIndex();
    index.addLine(anchor(1));
    index.addLine(`api-1  | ${anchor(2, HASH_B)}`);
    expect(index.hashesOf(1n)).toEqual([HASH_A]);
    expect(index.hashesOf(2n)).toEqual([HASH_B]);
    expect(index.hashesOf(3n)).toEqual([]);
  });

  it.each([
    ['another event', anchor(1, HASH_A, '2026-03-01T00:05:00.000000Z', 'audit.seal_failed')],
    ['a seq that is not a whole number', anchor(1.5)],
    ['a seq of zero', anchor(0)],
    ['a seq as text', anchor('1')],
    ['a hash of the wrong length', anchor(1, 'abc')],
    ['a hash in capitals', anchor(1, 'A'.repeat(64))],
    ['a window end that is not a time', anchor(1, HASH_A, 'tomorrow')],
    ['a window end before 1970', anchor(1, HASH_A, '1969-12-31T23:59:59Z')],
    ['text that is not JSON', 'audit.seal {not json'],
    ['JSON that is not an object', '[1, 2]'],
    ['a line with no brace', 'nothing here'],
    ['an empty line', ''],
  ])('is ignored for %s', (_name, line) => {
    const index = createAnchorIndex();
    index.addLine(line);
    expect(index.hashesOf(1n)).toEqual([]);
    expect(index.firstOutside(null, undefined, undefined)).toBeUndefined();
  });

  it('is ignored when it is longer than the limit in bytes, also when it is shorter in characters', () => {
    const index = createAnchorIndex();
    index.addLine(`${anchor(1)}${' '.repeat(MAX_LOG_LINE_BYTES)}`);
    index.addLine(`${anchor(2)}${'é'.repeat(MAX_LOG_LINE_BYTES / 2)}`);
    expect(index.hashesOf(1n)).toEqual([]);
    expect(index.hashesOf(2n)).toEqual([]);
  });

  it('keeps two different hashes for one seq, and one when the same line is logged twice', () => {
    const index = createAnchorIndex();
    index.addLine(anchor(1));
    index.addLine(anchor(1));
    expect(index.hashesOf(1n)).toEqual([HASH_A]);
    index.addLine(anchor(1, HASH_B));
    expect(index.hashesOf(1n)).toEqual([HASH_A, HASH_B]);
  });

  it('gives the same answer in any order of the lines, with the lines kept for the seal and a window end that conflicts', () => {
    const lines = [anchor(1, HASH_A, '2026-03-01T00:05:00Z'), anchor(1, HASH_A, '2026-03-01T00:10:00Z'), anchor(1, HASH_B, '2026-03-01T00:15:00Z'), anchor(1, HASH_C, '2026-03-01T00:20:00Z')];
    const forward = createAnchorIndex();
    const backward = createAnchorIndex();
    for (const line of lines) forward.addLine(line);
    for (const line of [...lines].reverse()) backward.addLine(line);
    for (const index of [forward, backward]) {
      expect(index.hashesOf(1n)).toEqual([HASH_A, HASH_B, HASH_C]);
      expect(index.linesOf(1n)).toHaveLength(4);
    }
    for (const [from, to] of [[undefined, undefined], [at('2026-03-01T00:15:00Z'), undefined], [undefined, at('2026-03-01T00:05:00Z')]] as const) {
      expect(forward.firstOutside(null, from, to)).toBe(1n);
      expect(backward.firstOutside(null, from, to)).toBe(1n);
    }
    expect(forward.firstOutside(null, at('2026-03-01T00:20:00Z'), at('2026-03-01T01:00:00Z'))).toBeUndefined();
    expect(backward.firstOutside(null, at('2026-03-01T00:20:00Z'), at('2026-03-01T01:00:00Z'))).toBeUndefined();
  });

  it('refuses a log that names more seals than a check takes, with a fixed error', () => {
    const index = createAnchorIndex(3);
    for (const seq of [1, 2, 3]) index.addLine(anchor(seq));
    index.addLine(anchor(2, HASH_B));
    expect(() => index.addLine(anchor(4))).toThrow(AuditVerifyError);
    expect(() => index.addLine(anchor(4))).toThrow('the logs given for the check hold more seals, or more different lines for one seal, than a check takes');
  });

  it(`keeps up to ${MAX_LINES_PER_SEAL} different lines for a seal and refuses more, whatever the time of the lines`, () => {
    const index = createAnchorIndex();
    for (let count = 0; count < MAX_LINES_PER_SEAL; count += 1) index.addLine(anchor(1, HASH_A, `2026-03-01T00:05:00.${String(count).padStart(6, '0')}Z`));
    index.addLine(anchor(1, HASH_A, '2026-03-01T00:05:00.000003Z'));
    expect(index.linesOf(1n)).toHaveLength(MAX_LINES_PER_SEAL);
    expect(() => index.addLine(anchor(1, HASH_A, '2026-03-01T00:05:01Z'))).toThrow(expect.objectContaining({ code: 'LOG_TOO_LARGE' }));
  });
});

describe('the seals that the logs hold and the range lacks', () => {
  const index = createAnchorIndex();
  for (const [seq, end] of [[2, '2026-03-01T00:10:00Z'], [4, '2026-03-01T00:20:00Z'], [5, '2026-03-01T00:25:00Z']] as const) index.addLine(anchor(seq, HASH_A, end));

  it('is the lowest seq above the given one, whatever order the lines came in', () => {
    expect(index.firstOutside(null, undefined, undefined)).toBe(2n);
    expect(index.firstOutside({ first: 1n, last: 2n }, undefined, undefined)).toBe(4n);
    expect(index.firstOutside({ first: 1n, last: 5n }, undefined, undefined)).toBeUndefined();
  });

  it('counts a seal whose window ends after from and by to: the end at from is out, the end at to is in', () => {
    expect(index.firstOutside(null, at('2026-03-01T00:10:00Z'), undefined)).toBe(4n);
    expect(index.firstOutside(null, at('2026-03-01T00:09:59.999999Z'), undefined)).toBe(2n);
    expect(index.firstOutside({ first: 1n, last: 2n }, undefined, at('2026-03-01T00:20:00Z'))).toBe(4n);
    expect(index.firstOutside({ first: 1n, last: 2n }, undefined, at('2026-03-01T00:19:59.999999Z'))).toBeUndefined();
    expect(index.firstOutside(null, at('2026-03-01T00:25:00Z'), at('2026-03-01T01:00:00Z'))).toBeUndefined();
  });

  it('is also a seal before the first one that was read, or after the last, and not one between them', () => {
    expect(index.firstOutside({ first: 4n, last: 5n }, undefined, undefined)).toBe(2n);
    expect(index.firstOutside({ first: 2n, last: 4n }, undefined, undefined)).toBe(5n);
    expect(index.firstOutside({ first: 2n, last: 5n }, undefined, undefined)).toBeUndefined();
    expect(index.firstOutside({ first: 4n, last: 5n }, at('2026-03-01T00:10:00Z'), undefined)).toBeUndefined();
  });

  it('counts a seal that has two lines when either of them ends in the range', () => {
    const conflicted = createAnchorIndex();
    conflicted.addLine(anchor(7, HASH_A, '2026-03-01T01:00:00Z'));
    conflicted.addLine(anchor(7, HASH_B, '2026-03-01T03:00:00Z'));
    expect(conflicted.firstOutside(null, at('2026-03-01T02:00:00Z'), at('2026-03-01T04:00:00Z'))).toBe(7n);
    expect(conflicted.firstOutside(null, at('2026-03-01T00:00:00Z'), at('2026-03-01T01:30:00Z'))).toBe(7n);
    expect(conflicted.firstOutside(null, at('2026-03-01T01:00:00Z'), at('2026-03-01T02:59:59Z'))).toBeUndefined();
  });
});

describe('the finding for a seal and its lines', () => {
  const stored: StoredSeal = {
    seq: 3n,
    windowStartMicros: 1_772_323_200_000_000n,
    windowEndMicros: 1_772_323_500_000_000n,
    eventCount: 0,
    eventsHash: Buffer.alloc(32, 1),
    prevSealHash: Buffer.alloc(32, 2),
    sealHash: Buffer.alloc(32, 0xaa),
    signature: null,
    sealedAtMicros: 1_772_323_600_000_000n,
  };
  const sound = soundOf(stored);
  if (sound === undefined) throw new Error('the fixture seal is not sound');

  it('is none for one line with the hash of the seal, anchor-missing for none and anchor-mismatch for another hash or two lines', () => {
    const index = createAnchorIndex();
    expect(anchorFinding(stored, sound, index).map((finding) => finding.code)).toEqual(['anchor-missing']);
    index.addLine(anchor(3, 'aa'.repeat(32), isoOfMicros(1_772_323_500_000_000n)));
    expect(anchorFinding(stored, sound, index)).toEqual([]);
    index.addLine(anchor(3, HASH_B));
    expect(anchorFinding(stored, sound, index).map((finding) => finding.code)).toEqual(['anchor-mismatch']);
    const other = createAnchorIndex();
    other.addLine(anchor(3, HASH_C));
    expect(anchorFinding(stored, sound, other).map((finding) => finding.code)).toEqual(['anchor-mismatch']);
  });

  it('is anchor-mismatch for the right hash logged with another window end, and for the right hash logged with two window ends', () => {
    const hash = 'aa'.repeat(32);
    const own = isoOfMicros(1_772_323_500_000_000n);
    const index = createAnchorIndex();
    index.addLine(anchor(3, hash, own));
    expect(anchorFinding(stored, sound, index)).toEqual([]);
    index.addLine(anchor(3, hash, '2026-03-01T00:10:00Z'));
    expect(anchorFinding(stored, sound, index).map((finding) => finding.code)).toEqual(['anchor-mismatch']);
    const moved = createAnchorIndex();
    moved.addLine(anchor(3, hash, '2026-03-01T00:10:00Z'));
    expect(anchorFinding(stored, sound, moved).map((finding) => finding.code)).toEqual(['anchor-mismatch']);
  });
});

describe('a log file', () => {
  it('is read to its last line, also without a final newline, skipping a line over the limit and ignoring text', async () => {
    const path = join(folder, 'one.log');
    const long = `${anchor(9)}${' '.repeat(MAX_LOG_LINE_BYTES * 2)}`;
    writeFileSync(path, [anchor(1), long, 'noise', anchor(2, HASH_B), anchor(3)].join('\n'));
    const index = createAnchorIndex();
    await readAnchorFile(path, index);
    expect([1n, 2n, 3n, 9n].map((seq) => index.hashesOf(seq))).toEqual([[HASH_A], [HASH_B], [HASH_A], []]);
  });

  it('is read as a stream: a million lines of which a handful are anchors, none kept but the anchors', async () => {
    const path = join(folder, 'million.log');
    const chunk = `${Array.from({ length: 1000 }, (_, position) => (position % 500 === 0 ? anchor(position / 500 + 1) : '{"level":30,"msg":"request"}')).join('\n')}\n`;
    writeFileSync(path, chunk.repeat(1000));
    const index = createAnchorIndex();
    await readAnchorFile(path, index);
    expect(index.hashesOf(1n)).toEqual([HASH_A]);
    expect(index.hashesOf(2n)).toEqual([HASH_A]);
    expect(index.hashesOf(3n)).toEqual([]);
  }, 60_000);

  it('reads many anchors across the chunks of a large file', async () => {
    const path = join(folder, 'many.log');
    writeFileSync(path, `${Array.from({ length: 5000 }, (_, position) => anchor(position + 1)).join('\n')}\n`);
    const index = createAnchorIndex();
    await readAnchorFile(path, index);
    expect(index.hashesOf(1n)).toEqual([HASH_A]);
    expect(index.hashesOf(5000n)).toEqual([HASH_A]);
    expect(index.firstOutside({ first: 1n, last: 4999n }, undefined, undefined)).toBe(5000n);
  });

  it('holds no anchor when it is compressed, and is not decoded', async () => {
    const path = join(folder, 'compressed.log.gz');
    writeFileSync(path, gzipSync(`${anchor(1)}\n`));
    const index = createAnchorIndex();
    await readAnchorFile(path, index);
    expect(index.hashesOf(1n)).toEqual([]);
  });

  it('is a fixed error that names no path when it is missing, is a folder or is a device', async () => {
    for (const path of [join(folder, 'missing.log'), folder, '/dev/null']) {
      const error = await readAnchorFile(path, createAnchorIndex()).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuditVerifyError);
      expect(error).toMatchObject({ code: 'LOG_UNREADABLE' });
      expect(String(error)).not.toContain(folder);
    }
  });

  it('keeps the error of an index that is full, and does not turn it into an unreadable file', async () => {
    const path = join(folder, 'full.log');
    writeFileSync(path, `${anchor(1)}\n${anchor(2)}\n`);
    const error = await readAnchorFile(path, createAnchorIndex(1)).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'LOG_TOO_LARGE' });
  });
});

describe('the time forms', () => {
  it('read a date as midnight UTC and a full time with up to six fraction digits', () => {
    expect(at('1970-01-01')).toBe(0n);
    expect(at('1970-01-01T00:00:01Z')).toBe(1_000_000n);
    expect(at('1970-01-01T00:00:01.5Z')).toBe(1_500_000n);
    expect(at('2026-03-01T00:05:00.000123Z')).toBe(1_772_323_500_000_123n);
    expect(at('9999-12-31T23:59:59.999999Z')).toBe(253_402_300_799_999_999n);
  });

  it('read a time before 1970, down to the year 0001, which a range may start or end at', () => {
    expect(at('1969-12-31T23:59:59.999999Z')).toBe(-1n);
    expect(at('1969-12-31')).toBe(-86_400_000_000n);
    expect(at('0001-01-01')).toBe(-62_135_596_800_000_000n);
  });

  it.each(['', '2026-02-30', '2026-13-01', '2026-03-01T24:00:00Z', '2026-03-01T00:00:00', '2026-03-01T00:00:00+01:00', '2026-03-01T00:00:00.1234567Z', '1 March 2026', '2026-3-1', '0000-12-31', '0000-01-01T00:00:00Z'])('refuse %j', (text) => {
    expect(at(text)).toBeUndefined();
  });
});
