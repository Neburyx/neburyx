import { describe, expect, it } from 'vitest';
import type { AnchorIndexBuilder } from './anchor-log.js';
import { GENESIS_PREV_SEAL_HASH, eventsHash, sealHash } from './seal-hash.js';
import { FINDING_CODES, AuditVerifyError, type AuditVerification, type Finding, type FindingCode } from './verify-findings.js';
import type { VerifyOptions } from './verify-audit.js';
import { VERIFY_AUDIT_EXIT, VERIFY_AUDIT_USAGE, createVerifyAuditCommand, parseVerifyAuditArgs, runVerifyAuditCommand, type VerifyAuditDeps, type VerifyCommandPool } from './verify-audit-command.js';

const OK: AuditVerification = { outcome: 'ok', sealsChecked: 4, firstSeq: 1n, lastSeq: 4n, lastSealHash: Buffer.alloc(32), eventsNotChecked: { seals: 0, months: [] }, signaturesChecked: false, anchorsChecked: false };

function streams() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { stdout: { write: (text: string) => void out.push(text) }, stderr: { write: (text: string) => void err.push(text) } }, out, err };
}

async function run(args: readonly string[], result: AuditVerification | Error, extra: Partial<VerifyAuditDeps> = {}) {
  const seen: VerifyOptions[] = [];
  const { io, out, err } = streams();
  const code = await runVerifyAuditCommand(args, io, {
    verify: (options) => {
      seen.push(options);
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
    readKeyFile: () => Promise.resolve(Buffer.from('KEY-TEXT')),
    readLog: () => Promise.resolve(),
    ...extra,
  });
  return { code, out: out.join(''), err: err.join(''), seen };
}

const PLACE = { seq: 7n, windowStartMicros: 1_772_323_200_000_000n, windowEndMicros: 1_772_323_500_000_000n } as const;

function finding(code: FindingCode, fields: { stored?: number; found?: number; seq?: bigint | null; windowStartMicros?: bigint | null; windowEndMicros?: bigint | null } = {}): Finding {
  const place = { ...PLACE, ...(fields.seq === undefined ? {} : { seq: fields.seq }), ...(fields.windowStartMicros === undefined ? {} : { windowStartMicros: fields.windowStartMicros }), ...(fields.windowEndMicros === undefined ? {} : { windowEndMicros: fields.windowEndMicros }) };
  const { stored = 2, found = 3 } = fields;
  switch (code) {
    case 'events-changed':
    case 'events-missing':
    case 'events-added':
      return { code, ...place, stored, found };
    case 'events-before-chain':
      return { code, ...place, found };
    default:
      return { code, ...place };
  }
}

const INVALID_ARGUMENTS: [string, string[]][] = [
    ['an unknown flag', ['--verbose', 'x']],
    ['a bare word', ['file']],
    ['a flag with no value', ['--from']],
    ['a flag whose value is another flag', ['--log', '--from']],
    ['an empty value', ['--log', '']],
    ['--from given twice', ['--from', '2026-03-01', '--from', '2026-03-02']],
    ['--to given twice', ['--to', '2026-03-01', '--to', '2026-03-02']],
    ['a time that is not one', ['--from', 'yesterday']],
    ['a date that does not exist', ['--to', '2026-02-30']],
    ['a time with an offset', ['--to', '2026-03-01T00:00:00+01:00']],
    ['a time before the year 0001', ['--from', '0000-12-31']],
    ['--from after --to', ['--from', '2026-03-02', '--to', '2026-03-01']],
    ['--from equal to --to', ['--from', '2026-03-01', '--to', '2026-03-01']],
    ['more than 16 keys', Array.from({ length: 17 }, () => ['--public-key', 'k']).flat()],
    ['more than 16 logs', Array.from({ length: 17 }, () => ['--log', 'l']).flat()],
];

describe('the arguments', () => {
  it('are none, or any of the four flags in any order', () => {
    expect(parseVerifyAuditArgs([])).toEqual({ ok: true, value: { keyFiles: [], logFiles: [] } });
    expect(parseVerifyAuditArgs(['--log', 'a.log', '--to', '2026-03-02', '--public-key', 'k.pem', '--from', '2026-03-01T00:00:00Z', '--log', 'b.log'])).toEqual({
      ok: true,
      value: {
        fromMicros: 1_772_323_200_000_000n,
        toMicros: 1_772_409_600_000_000n,
        keyFiles: [{ path: 'k.pem', position: 5 }],
        logFiles: [
          { path: 'a.log', position: 1 },
          { path: 'b.log', position: 9 },
        ],
      },
    });
  });

  it.each(INVALID_ARGUMENTS)('are refused for %s', (_name, args) => {
    expect(parseVerifyAuditArgs(args).ok).toBe(false);
  });

  it('are refused with exit 2 and the usage line on the error stream, with nothing checked and none of the text given', async () => {
    const { code, out, err, seen } = await run(['--from', 'SECRET-WORD'], OK);
    expect(code).toBe(2);
    expect(out).toBe('');
    expect(err).toContain(VERIFY_AUDIT_USAGE);
    expect(err).not.toContain('SECRET-WORD');
    expect(seen).toEqual([]);
  });
});

describe('the files of the command', () => {
  it.each(INVALID_ARGUMENTS)('are not opened when the arguments are refused for %s', async (_name, args) => {
    const opened: string[] = [];
    const { code, err, seen } = await run(['--log', 'a.log', '--public-key', 'k.pem', ...args], OK, {
      readKeyFile: (path) => {
        opened.push(path);
        return Promise.resolve(Buffer.from('KEY-TEXT'));
      },
      readLog: (path) => {
        opened.push(path);
        return Promise.resolve();
      },
    });
    expect([code, opened, seen]).toEqual([2, [], []]);
    expect(err).toContain(VERIFY_AUDIT_USAGE);
  });
});

describe('the report of a trail that holds', () => {
  it('is PASS with exit 0, the seals checked, and what was not checked', async () => {
    const { code, out, err } = await run([], OK);
    expect(code).toBe(0);
    expect(err).toBe('');
    expect(out).toBe(['PASS', 'range: seal 1 to seal 4 (4 seals)', 'chain: ok', 'events: checked against 4 seals', 'months not kept: none', 'signatures: not checked (no --public-key given)', 'anchors: not checked (no --log given)', ''].join('\n'));
  });

  it('says it checked signatures and logs when it did, and passes the keys and the logs on', async () => {
    const { code, out, seen } = await run(['--public-key', 'k.pem', '--log', 'l.log'], { ...OK, signaturesChecked: true, anchorsChecked: true });
    expect(code).toBe(0);
    expect(out).toContain('signatures: checked on 4 seals');
    expect(out).toContain('anchors: matched 4 seals');
    expect(seen[0]?.publicKeys).toEqual(['KEY-TEXT']);
    expect(seen[0]?.anchors).toBeDefined();
  });

  it('says that the seals before a range, and the events of months no longer kept, were not checked', async () => {
    const { out } = await run(['--from', '2026-03-01'], { ...OK, firstSeq: 41n, lastSeq: 50n, sealsChecked: 10, eventsNotChecked: { seals: 3, months: ['2026-01', '2026-02'] } });
    expect(out).toContain('not checked: whatever the table holds for the seals before seal 41 (positions 1 to 40); the chain was started from the stored seal 40');
    expect(out).not.toContain('the 40 seals before');
    expect(out).toContain('events: checked against 7 seals');
    expect(out).toContain('months not kept: 2026-01, 2026-02 (3 seals were verified from the seals alone)');
  });

  it('gives the range to the check as microseconds', async () => {
    const { seen } = await run(['--from', '2026-03-01', '--to', '2026-03-01T01:00:00.5Z'], OK);
    expect(seen[0]).toEqual({ fromMicros: 1_772_323_200_000_000n, toMicros: 1_772_326_800_500_000n });
  });
});

describe('the report of a trail that does not hold', () => {
  it('is FAIL with exit 1 on the output stream, and one sentence for each finding code', async () => {
    for (const code of FINDING_CODES) {
      const result = await run([], { outcome: 'findings', findings: [finding(code)], sealsCheckedBefore: 6 });
      expect(result.code).toBe(1);
      expect(result.err).toBe('');
      expect(result.out.startsWith('FAIL\n')).toBe(true);
      expect(result.out).toContain(`: ${code}: `);
      expect(result.out).toContain('seal 7 (window 2026-03-01T00:00:00.000000Z to 2026-03-01T00:05:00.000000Z)');
      expect(result.out).toContain('seals checked before the first finding: 6');
    }
  });

  it('says for anchor-mismatch that the hash, the window end, a second line and the bounds in the table can each be the cause', async () => {
    const result = await run([], { outcome: 'findings', findings: [finding('anchor-mismatch')], sealsCheckedBefore: 0 });
    expect(result.out).toContain('anchor-mismatch: the logs hold a different hash or window end for the seal, more than one line for it, or the table holds it with bounds the logs do not give');
  });

  it('names the counts for events, and the trail itself for events before the chain', async () => {
    const changed = await run([], { outcome: 'findings', findings: [finding('events-missing', { stored: 5, found: 4 })], sealsCheckedBefore: 0 });
    expect(changed.out).toContain('sealed 5, found 4');
    const before = await run([], { outcome: 'findings', findings: [finding('events-before-chain', { seq: null, windowStartMicros: null, windowEndMicros: null, found: 3 })], sealsCheckedBefore: 0 });
    expect(before.out).toContain('  trail: events-before-chain: 3 events lie before the first seal');
  });

  it('writes a time too large for the clock without throwing', async () => {
    const result = await run([], { outcome: 'findings', findings: [finding('seal-premature', { windowStartMicros: 9_000_000_000_000_000_000n, windowEndMicros: 9_100_000_000_000_000_000n })], sealsCheckedBefore: 0 });
    expect(result.code).toBe(1);
    expect(result.out).toContain('a time out of range');
  });

  it('writes no hash, signature, key text or log line', async () => {
    const result = await run(['--public-key', 'k.pem', '--log', 'l.log'], { outcome: 'findings', findings: FINDING_CODES.map((code) => finding(code)), sealsCheckedBefore: 1 });
    expect(result.out + result.err).not.toMatch(/KEY-TEXT|[0-9a-f]{32}/u);
  });
});

describe('a check that could not be made', () => {
  it('is exit 2 with a sentence on the error stream when no seal lies in the range, saying whether the trail holds events', async () => {
    const held = await run([], { outcome: 'nothing-to-check', trailHoldsEvents: true });
    const empty = await run([], { outcome: 'nothing-to-check', trailHoldsEvents: false });
    expect([held.code, empty.code, held.out, empty.out]).toEqual([2, 2, '', '']);
    expect(held.err).toContain('the trail holds events');
    expect(empty.err).toContain('the trail holds no events');
  });

  it.each([
    ['VERIFY_FAILED', 'the audit trail could not be read for the check'],
    ['KEY_INVALID', 'Ed25519 public key in PEM form'],
    ['LOG_UNREADABLE', 'a file given with --log cannot be read'],
    ['LOG_TOO_LARGE', 'hold more seals, or more different lines for one seal, than a check takes'],
    ['OPTIONS_INVALID', 'the check could not be made'],
  ] as const)('is exit 2 with a fixed sentence for the error %s', async (code, text) => {
    const result = await run([], new AuditVerifyError(code));
    expect(result.code).toBe(2);
    expect(result.out).toBe('');
    expect(result.err).toContain(text);
  });

  it('is exit 2 with one fixed sentence for any other error, whatever it says', async () => {
    const result = await run([], new Error('connect ECONNREFUSED postgres://login:SECRET@host/db'));
    expect(result.code).toBe(2);
    expect(result.err).toBe('the check could not be made\n');
  });

  it('is exit 2 before any check when a key file cannot be read', async () => {
    const result = await run(['--public-key', 'missing.pem'], OK, { readKeyFile: () => Promise.reject(new Error('ENOENT missing.pem')) });
    expect(result.code).toBe(2);
    expect(result.err).toBe('--public-key (argument 1) cannot be read: it is missing, not a regular file, not readable or too large\n');
    expect(result.err).not.toContain('missing.pem');
    expect(result.seen).toEqual([]);
  });

  it('reads the logs before the check starts, and a log that cannot be read stops it', async () => {
    const order: string[] = [];
    const read = async (path: string, _index: AnchorIndexBuilder): Promise<void> => {
      order.push(`log ${path}`);
    };
    const { io } = streams();
    await runVerifyAuditCommand(['--log', 'a.log', '--log', 'b.log'], io, {
      verify: () => {
        order.push('verify');
        return Promise.resolve(OK);
      },
      readLog: read,
    });
    expect(order).toEqual(['log a.log', 'log b.log', 'verify']);
    const failed = await run(['--log', 'x.log'], OK, { readLog: () => Promise.reject(new AuditVerifyError('LOG_UNREADABLE')) });
    expect([failed.code, failed.seen]).toEqual([2, []]);
  });

  it('names the flag and the position of the log that failed, among several, and nothing of its path', async () => {
    const reads: string[] = [];
    const failed = await run(['--log', 'a.log', '--from', '2026-03-01', '--log', 'secret-b.log'], OK, {
      readLog: (path) => {
        reads.push(path);
        return path === 'secret-b.log' ? Promise.reject(new Error('EACCES secret-b.log')) : Promise.resolve();
      },
    });
    expect(failed.code).toBe(2);
    expect(failed.err).toBe('--log (argument 5) cannot be read: it is missing, not a regular file, not readable or too large\n');
    expect(reads).toEqual(['a.log', 'secret-b.log']);
    expect(failed.seen).toEqual([]);
  });

  it('uses the exit codes that the page documents', () => {
    expect(VERIFY_AUDIT_EXIT).toEqual({ verified: 0, mismatch: 1, notChecked: 2 });
  });
});

describe('the command line', () => {
  function pools() {
    const created: unknown[] = [];
    let ended = 0;
    const pool: VerifyCommandPool = {
      connect: () => Promise.reject(new Error('not reached in this test')),
      end: () => {
        ended += 1;
        return Promise.resolve();
      },
      on: () => pool,
    };
    return { created, ended: () => ended, create: (config: unknown) => (created.push(config), pool) };
  }

  async function runCommand(args: readonly string[], env: Record<string, string | undefined>) {
    const made = pools();
    const command = createVerifyAuditCommand((config) => made.create(config));
    const { io, out, err } = streams();
    const code = await command.run(args, env, io);
    return { code, out: out.join(''), err: err.join(''), made };
  }

  describe('a pool that is closed after a check that passes', () => {
    const WINDOW_START = 1_772_323_200_000_000n;
    const WINDOW_END = WINDOW_START + 300_000_000n;
    const EMPTY_EVENTS = eventsHash([]);
    const SEAL = sealHash({ prevSealHash: GENESIS_PREV_SEAL_HASH, seq: 1n, windowStartMicros: WINDOW_START, windowEndMicros: WINDOW_END, eventCount: 0, eventsHash: EMPTY_EVENTS });

    function passingPool(end: () => Promise<void>): VerifyCommandPool {
      const answers = (text: string): unknown[] => {
        if (text.includes('clock_timestamp')) return [{ instant: String(WINDOW_END + 3_600_000_000n) }];
        if (text.includes('FROM public.audit_seals AS s')) {
          return [{ seq: '1', start_micros: String(WINDOW_START), end_micros: String(WINDOW_END), event_count: 0, events_hash: EMPTY_EVENTS, prev_seal_hash: GENESIS_PREV_SEAL_HASH, seal_hash: SEAL, signature: null, sealed_micros: String(WINDOW_END + 1_000_000n) }];
        }
        if (text.includes('pg_inherits')) return [{ lower: String(WINDOW_START - 86_400_000_000n), upper: String(WINDOW_END + 86_400_000_000n) }];
        if (text.includes('count(*)')) return [{ found: '0' }];
        return [];
      };
      const client = { on: () => undefined, removeListener: () => undefined, release: () => undefined, query: (text: string) => Promise.resolve({ rows: answers(text) }) };
      // the fake client answers only the statements the check sends
      const pool: VerifyCommandPool = { connect: () => Promise.resolve(client as never), end, on: () => pool };
      return pool;
    }

    it('is a PASS with exit 0 when the pool is closed', async () => {
      const { io, out, err } = streams();
      const code = await createVerifyAuditCommand(() => passingPool(() => Promise.resolve())).run([], { DATABASE_URL: 'postgres://u:p@host/db' }, io);
      expect([code, err]).toEqual([0, []]);
      expect(out.join('')).toContain('PASS\nrange: seal 1 to seal 1 (1 seals)');
    });

    it('reports nothing and exits 2 with a fixed sentence when the same pool cannot be closed, so that a run is never a pass with a connection left open', async () => {
      const { io, out, err } = streams();
      const code = await createVerifyAuditCommand(() => passingPool(() => Promise.reject(new Error('close failed at SECRET')))).run([], { DATABASE_URL: 'postgres://u:p@host/db' }, io);
      expect(code).toBe(2);
      expect(out).toEqual([]);
      expect(err.join('')).toBe('the connection to the database could not be closed cleanly: the check is not reported\n');
    });
  });

  it('checks the arguments before the connection string: a bad argument wins, with the usage and no pool', async () => {
    const result = await runCommand(['--nope'], {});
    expect(result.code).toBe(2);
    expect(result.err).toContain(VERIFY_AUDIT_USAGE);
    expect(result.made.created).toEqual([]);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a URL', 'not a url'],
    ['another scheme', 'mysql://u:p@host/db'],
    ['a part that does not decode', 'postgres://u:%zz@host/db'],
  ])('is exit 2 with no pool when DATABASE_URL is %s, and the sentence holds none of its text', async (_name, url) => {
    const result = await runCommand([], { DATABASE_URL: url });
    expect(result.code).toBe(2);
    expect(result.err).toContain('DATABASE_URL must hold');
    expect(result.err).not.toContain('%zz');
    expect(result.made.created).toEqual([]);
  });

  it.each(['postgres://u:p@host:5432/db', 'postgresql://u:p%40ss@host/db'])('opens one pool for %s, ends it, and is exit 2 when the connection fails', async (url) => {
    const result = await runCommand([], { DATABASE_URL: url });
    expect(result.code).toBe(2);
    expect(result.made.created).toHaveLength(1);
    expect(result.made.created[0]).toMatchObject({ max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 60_000, query_timeout: 60_000 });
    expect(result.made.ended()).toBe(1);
    expect(result.err).toBe('the audit trail could not be read for the check\n');
  });
});
