import { describe, expect, it } from 'vitest';
import { GENESIS_PREV_SEAL_HASH, SealHashError, eventsHash, serializeEvent, sealHash, type SealableEvent, type SealHashInput } from './seal-hash.js';

const PREFIX = '0192f000-0000-7000-8000-';
const EMPTY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const first: SealableEvent = {
  id: `${PREFIX}000000000001`,
  at: '2026-12-15T10:00:00.123456Z',
  actorId: `${PREFIX}00000000ffff`,
  actorRole: 'investigator',
  action: 'graph.expand',
  result: 'success',
  sourceId: 'alpha',
  investigationId: `${PREFIX}0000000000a1`,
  resourceType: 'entity',
  resourceRef: 'ref-1',
  traceId: 'trace-1',
  detail: '{"count": 1}',
};
const second: SealableEvent = {
  id: `${PREFIX}000000000002`,
  at: '2026-12-15T10:00:00.123457Z',
  actorId: `${PREFIX}00000000ffff`,
  actorRole: 'system',
  action: 'audit.read',
  result: 'denied',
  sourceId: null,
  investigationId: null,
  resourceType: null,
  resourceRef: null,
  traceId: 'trace-2',
  detail: null,
};
const odd: SealableEvent = {
  ...first,
  id: `${PREFIX}000000000003`,
  at: '2026-12-15T10:00:01.000000Z',
  actorRole: 'invéstigator',
  result: 'failed',
  investigationId: null,
  resourceRef: 'tab\there \u0001 "q" \\ é 日本 😀',
  traceId: 'trace-3',
  detail: '{"a": {"b": 2, "z": 1}, "c": 1, "bb": 2}',
};
const jsonNull: SealableEvent = { ...second, detail: 'null' };

const WINDOW_START = 1797328800000000n;
const WINDOW_END = 1797329100000000n;
const base: SealHashInput = { prevSealHash: GENESIS_PREV_SEAL_HASH, seq: 1n, windowStartMicros: WINDOW_START, windowEndMicros: WINDOW_END, eventCount: 2, eventsHash: eventsHash([serializeEvent(first), serializeEvent(second)]) };
const hex = (bytes: Buffer): string => bytes.toString('hex');

describe('serializeEvent', () => {
  it('is one line, a JSON array of twelve strings or nulls in a fixed order, the same every time (a fixed vector)', () => {
    const line = serializeEvent(first);
    expect(line).toBe(
      '["0192f000-0000-7000-8000-000000000001","2026-12-15T10:00:00.123456Z","0192f000-0000-7000-8000-00000000ffff","investigator","graph.expand","success","alpha","0192f000-0000-7000-8000-0000000000a1","entity","ref-1","trace-1","{\\"count\\": 1}"]',
    );
    expect(serializeEvent(first)).toBe(line);
    expect(line).not.toContain('\n');
  });

  it('writes a column that is SQL NULL as null and a jsonb null as the text "null"', () => {
    expect(serializeEvent(second)).toBe(
      '["0192f000-0000-7000-8000-000000000002","2026-12-15T10:00:00.123457Z","0192f000-0000-7000-8000-00000000ffff","system","audit.read","denied",null,null,null,null,"trace-2",null]',
    );
    expect(serializeEvent(jsonNull)).toBe(
      '["0192f000-0000-7000-8000-000000000002","2026-12-15T10:00:00.123457Z","0192f000-0000-7000-8000-00000000ffff","system","audit.read","denied",null,null,null,null,"trace-2","null"]',
    );
  });

  it('writes a role that is missing as null', () => {
    expect(serializeEvent({ ...first, actorRole: null })).toContain('"0192f000-0000-7000-8000-00000000ffff",null,"graph.expand"');
  });

  it('escapes with the rules of JSON.stringify and keeps non-ASCII text and the database order of jsonb keys (a fixed vector)', () => {
    expect(serializeEvent(odd)).toBe(
      '["0192f000-0000-7000-8000-000000000003","2026-12-15T10:00:01.000000Z","0192f000-0000-7000-8000-00000000ffff","invéstigator","graph.expand","failed","alpha",null,"entity","tab\\there \\u0001 \\"q\\" \\\\ é 日本 😀","trace-3","{\\"a\\": {\\"b\\": 2, \\"z\\": 1}, \\"c\\": 1, \\"bb\\": 2}"]',
    );
  });

  it.each([
    ['no fraction digits', '2026-12-15T10:00:00Z'],
    ['milliseconds only', '2026-12-15T10:00:00.123Z'],
    ['an offset instead of Z', '2026-12-15T10:00:00.123456+00:00'],
    ['a space instead of T', '2026-12-15 10:00:00.123456Z'],
    ['not a time', 'yesterday'],
  ])('refuses a time with %s, naming the field and holding no value', (_name, at) => {
    expect(() => serializeEvent({ ...first, at })).toThrow(SealHashError);
    try {
      serializeEvent({ ...first, at });
    } catch (error) {
      expect((error as SealHashError).field).toBe('at');
      expect((error as Error).message).not.toContain(at);
    }
  });
});

describe('eventsHash', () => {
  it('is the SHA-256 of each line followed by a line feed (fixed vectors)', () => {
    expect(hex(eventsHash([]))).toBe(EMPTY_HASH);
    expect(hex(eventsHash([serializeEvent(first)]))).toBe('4a2af272ec761e4e25749b075aeb9ec0f93db561908377290548df1a195044be');
    expect(hex(eventsHash([serializeEvent(first), serializeEvent(second)]))).toBe('3279e6b7d7a4e06d2402f4130b39592ca2a4512d2ccdbf515e9e8df49188986f');
  });

  it('changes when two events change places', () => {
    expect(hex(eventsHash([serializeEvent(second), serializeEvent(first)]))).toBe('619504ee1254127bea75a19d206d822f493935aca5f6f404dc7817bb53f3310e');
  });

  it('is 32 bytes and takes any iterable of lines', () => {
    function* lines(): Generator<string> {
      yield serializeEvent(first);
      yield serializeEvent(second);
    }
    expect(eventsHash(lines())).toHaveLength(32);
    expect(hex(eventsHash(lines()))).toBe('3279e6b7d7a4e06d2402f4130b39592ca2a4512d2ccdbf515e9e8df49188986f');
  });
});

describe('sealHash', () => {
  it('is the SHA-256 of the previous hash, seq, the window, the count and the events hash (fixed vectors)', () => {
    expect(hex(sealHash(base))).toBe('2e1d6d5565343fa7bec2bac75b1fcbf319afc53c0e8857dae760cc3275559106');
    const next: SealHashInput = { ...base, prevSealHash: sealHash(base), seq: 2n, windowStartMicros: WINDOW_END, windowEndMicros: WINDOW_END + 300000000n, eventCount: 0, eventsHash: eventsHash([]) };
    expect(hex(sealHash(next))).toBe('41a789efd7cff740443b51ced0982fc7069b4ae0ea7088a7ef0610846efcea49');
  });

  it.each([
    ['seq', { seq: 2n }, '3f1c8e96350ff5dd18e39420fd616d26d8156964057bc83dd6b29afc4c20edcd'],
    ['the count', { eventCount: 3 }, '409c5d577868b7575209612336789100131c96a2e9fd5938b22f0530ff705b76'],
    ['the previous hash', { prevSealHash: Buffer.alloc(32, 1) }, '1342093600c6a583b2021f5c1a7e6bcae096b0d904f57f5c4e0f36df2c7390e7'],
    ['the start of the window', { windowStartMicros: WINDOW_START + 1n }, 'b2696ce094965eaef2139a18aaba1a514a4d7ad4a60a2077f8e25841e6143516'],
    ['the end of the window', { windowEndMicros: WINDOW_END + 1n }, 'de61198ace70dd2468ca5306192df5659ffdecb101dca8f214e89b7cd269e761'],
    ['the events hash', { eventsHash: eventsHash([serializeEvent(second), serializeEvent(first)]) }, '950b3bc5db3cbe304db7857bee7ba1844b4ad76f3fa6ba1e4d35a3a849d2725a'],
  ] as const)('changes with %s', (_name, change, expected) => {
    const changed = sealHash({ ...base, ...change });
    expect(hex(changed)).toBe(expected);
    expect(hex(changed)).not.toBe(hex(sealHash(base)));
  });

  it.each([
    ['prevSealHash', { prevSealHash: Buffer.alloc(31) }],
    ['eventsHash', { eventsHash: Buffer.alloc(33) }],
    ['seq', { seq: 0n }],
    ['eventCount', { eventCount: -1 }],
    ['eventCount', { eventCount: 2147483648 }],
    ['eventCount', { eventCount: 1.5 }],
    ['windowEndMicros', { windowEndMicros: WINDOW_START }],
    ['windowStartMicros', { windowStartMicros: -1n }],
  ] as const)('refuses an input that cannot be hashed (%s), naming the field and holding no value', (field, change) => {
    const input = { ...base, ...change } as SealHashInput;
    expect(() => sealHash(input)).toThrow(SealHashError);
    try {
      sealHash(input);
    } catch (error) {
      expect((error as SealHashError).field).toBe(field);
      expect((error as Error).message).toBe(`the seal input is invalid: ${field}`);
    }
  });

  it('accepts the largest count', () => {
    expect(sealHash({ ...base, eventCount: 2147483647 })).toHaveLength(32);
  });
});

describe('GENESIS_PREV_SEAL_HASH', () => {
  it('is 32 zero bytes', () => {
    expect(GENESIS_PREV_SEAL_HASH).toEqual(Buffer.alloc(32));
  });
});
