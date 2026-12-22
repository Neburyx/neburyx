import { describe, expect, it } from 'vitest';
import type { AuditMonth, DropRequest, MonthSeal, RetentionStore } from './retention-store.js';
import { createRetentionTask } from './retention-task.js';
import { DROP_ATTEMPTS, DROP_PAUSE_MS, coversMonth, removeExpiredMonths, type RetentionOptions } from './retention.js';
import type { AuditVerification, Finding } from './verify-findings.js';

const WINDOW = 300_000_000n;
const at = (instant: string): bigint => BigInt(Date.parse(instant)) * 1000n;
const monthOf = (month: string, next: string): AuditMonth => ({ month, lowerMicros: at(`${month}-01T00:00:00Z`), upperMicros: at(`${next}-01T00:00:00Z`) });
const FEBRUARY = monthOf('2026-02', '2026-03');
const HASH = Buffer.alloc(32, 1);

/** Seals of consecutive windows from `start`, numbered from `seq`. */
const sealsFrom = (start: bigint, count: number, seq = 1n): MonthSeal[] =>
  Array.from({ length: count }, (_unused, index) => ({ seq: seq + BigInt(index), startMicros: start + BigInt(index) * WINDOW, endMicros: start + BigInt(index + 1) * WINDOW }));

/** The last three windows of February, the chain's first seals. */
const TAIL = sealsFrom(FEBRUARY.upperMicros - 3n * WINDOW, 3);

const ok = (seals: readonly MonthSeal[], notChecked = 0): AuditVerification => ({
  outcome: 'ok',
  sealsChecked: seals.length,
  firstSeq: seals[0]?.seq ?? 0n,
  lastSeq: seals.at(-1)?.seq ?? 0n,
  lastSealHash: HASH,
  eventsNotChecked: { seals: notChecked, months: [] },
  signaturesChecked: false,
  anchorsChecked: false,
});

const PLACE = { seq: 1n, windowStartMicros: null, windowEndMicros: null };
const found = (finding: Finding): AuditVerification => ({ outcome: 'findings', findings: [finding], sealsCheckedBefore: 0 });
const EVENTS_CHANGED: Finding = { ...PLACE, code: 'events-changed', stored: 2, found: 2 };
const SEAL_CHANGED: Finding = { ...PLACE, code: 'seal-changed' };

interface World {
  readonly months?: readonly AuditMonth[];
  readonly seals?: readonly MonthSeal[];
  readonly first?: MonthSeal;
  readonly drop?: (request: DropRequest) => Promise<number | undefined>;
  readonly verification?: RetentionOptions['verify'];
  readonly options?: Partial<RetentionOptions>;
}

async function run(world: World) {
  const requests: DropRequest[] = [];
  const order: string[] = [];
  const pauses: number[] = [];
  const seals = world.seals ?? TAIL;
  const store: RetentionStore = {
    recordStart: () => Promise.resolve(),
    recordEnd: () => Promise.resolve(),
    expiredMonths: () => Promise.resolve(world.months ?? [FEBRUARY]),
    sealsOfMonth: () => Promise.resolve(seals),
    firstSeal: () => Promise.resolve(world.first),
    drop: (request) => {
      order.push('drop');
      requests.push(request);
      return world.drop?.(request) ?? Promise.resolve(3);
    },
  };
  const result = await removeExpiredMonths(store, {
    retentionDays: 365,
    publicKeys: [],
    verify: world.verification ?? (() => Promise.resolve(ok(seals))),
    newId: () => 'event-id',
    onRemoving: () => void order.push('removing'),
    sleep: (ms) => Promise.resolve(void pauses.push(ms)),
    ...world.options,
  });
  return { result, requests, order, pauses };
}

const failing = (code: string) => () => Promise.reject(Object.assign(new Error('refused'), { code }));

describe('whether the seals cover a month', () => {
  it('takes windows from the start of the chain or of the month to the end of the month, one after the other', () => {
    expect(coversMonth(FEBRUARY, TAIL)).toBe(true);
    expect(coversMonth(FEBRUARY, sealsFrom(FEBRUARY.lowerMicros, 8064, 500n))).toBe(true);
  });

  it('refuses a month with no seal, a start inside the month, an end before its end, and a gap', () => {
    expect(coversMonth(FEBRUARY, [])).toBe(false);
    expect(coversMonth(FEBRUARY, sealsFrom(FEBRUARY.upperMicros - 3n * WINDOW, 3, 500n))).toBe(false);
    expect(coversMonth(FEBRUARY, TAIL.slice(0, 2))).toBe(false);
    expect(coversMonth(FEBRUARY, TAIL.filter((seal) => seal.seq !== 2n))).toBe(false);
  });

  it('refuses a window that is longer, off the 5-minute boundary, outside the month, numbered out of turn or without bounds', () => {
    // the fixture makes exactly three
    const [first, second, third] = TAIL as [MonthSeal, MonthSeal, MonthSeal];
    expect(coversMonth(FEBRUARY, [first, { ...second, endMicros: third.endMicros }])).toBe(false);
    expect(coversMonth(FEBRUARY, [first, second, { ...third, startMicros: (third.startMicros ?? 0n) + 1n, endMicros: (third.endMicros ?? 0n) + 1n }])).toBe(false);
    expect(coversMonth(FEBRUARY, sealsFrom(FEBRUARY.upperMicros - 2n * WINDOW, 3))).toBe(false);
    expect(coversMonth(FEBRUARY, [first, second, { ...third, seq: 9n }])).toBe(false);
    expect(coversMonth(FEBRUARY, [first, second, { ...third, endMicros: null }])).toBe(false);
  });
});

describe('the removal of the months past the retention', () => {
  it('logs, then asks for the drop with the last seal of the verified month', async () => {
    const { result, requests, order } = await run({});
    expect(result).toEqual({ dropped: [{ month: '2026-02', events: 3 }], kept: [] });
    expect(order).toEqual(['removing', 'drop']);
    expect(requests).toEqual([{ month: FEBRUARY, retentionDays: 365, reference: { seq: 3n, sealHash: HASH, endMicros: FEBRUARY.upperMicros }, signatures: 'not-checked-no-key', eventId: 'event-id', traceId: 'retention' }]);
  });

  it('keeps a month with a finding, under the code of the first one, and asks for nothing', async () => {
    const { result, requests } = await run({ verification: () => Promise.resolve(found(EVENTS_CHANGED)) });
    expect(result).toEqual({ dropped: [], kept: [{ month: '2026-02', reason: 'events-changed' }] });
    expect(requests).toEqual([]);
  });

  it('keeps a month with a window that was not checked against events', async () => {
    const { result, requests } = await run({ verification: () => Promise.resolve(ok(TAIL, 1)) });
    expect(result.kept).toEqual([{ month: '2026-02', reason: 'events-not-checked' }]);
    expect(requests).toEqual([]);
  });

  it('keeps a month whose stored seals are not the ones that were verified', async () => {
    const { result, requests } = await run({ verification: () => Promise.resolve(ok(TAIL.slice(0, 2))) });
    expect(result.kept).toEqual([{ month: '2026-02', reason: 'not-sealed' }]);
    expect(requests).toEqual([]);
  });

  it('ties a month with nothing to verify to the first seal, only when that seal starts at or after the month\'s end', async () => {
    const nothing = () => Promise.resolve<AuditVerification>({ outcome: 'nothing-to-check', trailHoldsEvents: true });
    // the fixture makes exactly one
    const [later] = sealsFrom(FEBRUARY.upperMicros, 1) as [MonthSeal];
    // the month holds no seal; the first seal's own range does
    const firstOnly: RetentionOptions['verify'] = ({ fromMicros }) => Promise.resolve(fromMicros === later.startMicros ? ok([later]) : { outcome: 'nothing-to-check', trailHoldsEvents: true });
    expect((await run({ verification: firstOnly, first: later })).requests.map((request) => request.reference)).toEqual([{ seq: later.seq, sealHash: HASH, endMicros: later.endMicros }]);
    const changed = await run({ verification: ({ fromMicros }) => Promise.resolve(fromMicros === later.startMicros ? found(SEAL_CHANGED) : { outcome: 'nothing-to-check', trailHoldsEvents: true }), first: later });
    expect(changed.result.kept).toEqual([{ month: '2026-02', reason: 'seal-changed' }]);
    expect(changed.requests).toEqual([]);
    for (const first of [undefined, TAIL[0]]) {
      const kept = await run({ verification: nothing, ...(first === undefined ? {} : { first }) });
      expect(kept.result.kept).toEqual([{ month: '2026-02', reason: 'not-sealed' }]);
      expect(kept.requests).toEqual([]);
    }
  });

  it('checks against the keys and the signing date, and says what the signatures of the month came to', async () => {
    const signed = (signing?: { excused: number; vouched: boolean }) => (check: { publicKeys?: readonly string[]; signedFromMicros?: bigint }) => {
      expect(check).toMatchObject({ publicKeys: ['key'], signedFromMicros: 5n });
      // `ok` always builds the ok result
      return Promise.resolve<AuditVerification>({ ...(ok(TAIL) as Extract<AuditVerification, { outcome: 'ok' }>), ...(signing === undefined ? {} : { signing }) });
    };
    const keys = { publicKeys: ['key'], signedFromMicros: 5n };
    expect((await run({ options: keys, verification: signed({ excused: 0, vouched: true }) })).requests.map((request) => request.signatures)).toEqual(['checked']);
    expect((await run({ options: keys, verification: signed({ excused: 2, vouched: true }) })).requests.map((request) => request.signatures)).toEqual(['not-checked-signing-date']);
    const unvouched = await run({ options: keys, verification: signed({ excused: 2, vouched: false }) });
    expect(unvouched.result.kept).toEqual([{ month: '2026-02', reason: 'no-signed-seal' }]);
    expect(unvouched.requests).toEqual([]);
  });

  it('asks the check for no signature where no key is configured, whatever the date says', async () => {
    const { requests } = await run({
      options: { signedFromMicros: 5n },
      verification: (check) => {
        expect(Object.keys(check).sort()).toEqual(['fromMicros', 'toMicros']);
        return Promise.resolve(ok(TAIL));
      },
    });
    expect(requests.map((request) => request.signatures)).toEqual(['not-checked-no-key']);
  });

  it('keeps a partition that is not one calendar month', async () => {
    const { result, requests } = await run({ months: [{ ...FEBRUARY, upperMicros: at('2026-04-01T00:00:00Z') }] });
    expect(result.kept).toEqual([{ month: '2026-02', reason: 'not-a-month' }]);
    expect(requests).toEqual([]);
  });

  it('goes on with the next month when one cannot be checked', async () => {
    const january = monthOf('2026-01', '2026-02');
    const { result } = await run({
      months: [january, FEBRUARY],
      verification: ({ fromMicros }) => (fromMicros === january.lowerMicros ? Promise.reject(new Error('no connection')) : Promise.resolve(ok(TAIL))),
    });
    expect(result).toEqual({ dropped: [{ month: '2026-02', events: 3 }], kept: [{ month: '2026-01', reason: 'check-failed' }] });
  });

  it('asks again while the locks are busy, a few times with a pause, then keeps the month for the next run', async () => {
    const busy = await run({ drop: failing('55P03') });
    expect(busy.result.kept).toEqual([{ month: '2026-02', reason: 'busy' }]);
    expect(busy.requests).toHaveLength(DROP_ATTEMPTS);
    expect(busy.pauses).toEqual(Array.from({ length: DROP_ATTEMPTS - 1 }, () => DROP_PAUSE_MS));
  });

  it('asks once when the database refuses for another reason', async () => {
    for (const [code, reason] of [['AU003', 'not-sealed'], ['AU001', 'refused'], ['AU002', 'refused']] as const) {
      const refused = await run({ drop: failing(code) });
      expect(refused.result.kept).toEqual([{ month: '2026-02', reason }]);
      expect(refused.requests).toHaveLength(1);
    }
  });

  it('does not count a month as kept that is gone by the end of the run', async () => {
    let listed = 0;
    const seals = TAIL;
    const store: RetentionStore = {
      recordStart: () => Promise.resolve(),
      recordEnd: () => Promise.resolve(),
      expiredMonths: () => Promise.resolve((listed += 1) === 1 ? [FEBRUARY] : []),
      sealsOfMonth: () => Promise.resolve(seals),
      firstSeal: () => Promise.resolve(undefined),
      drop: () => Promise.reject(new Error('the answer was lost')),
    };
    const result = await removeExpiredMonths(store, { retentionDays: 365, publicKeys: [], verify: () => Promise.resolve(ok(seals)), newId: () => 'event-id', onRemoving: () => undefined });
    expect(result).toEqual({ dropped: [], kept: [] });
  });

  it('says nothing of a month that is already gone', async () => {
    const { result } = await run({ drop: () => Promise.resolve(undefined) });
    expect(result).toEqual({ dropped: [], kept: [] });
  });
});

describe('the retention task', () => {
  const task = (store: Partial<RetentionStore>) => {
    const calls: string[] = [];
    const failures: string[] = [];
    const held: RetentionStore = {
      recordStart: () => Promise.resolve(void calls.push('start')),
      recordEnd: (_runId, blocked) => Promise.resolve(void calls.push(`end ${blocked}`)),
      expiredMonths: () => Promise.resolve([]),
      sealsOfMonth: () => Promise.resolve([]),
      firstSeal: () => Promise.resolve(undefined),
      drop: () => Promise.resolve(undefined),
      ...store,
    };
    const made = createRetentionTask({
      logger: { warn: () => undefined, error: (fields) => void failures.push(String(fields['event'])) },
      retentionDays: () => 365,
      signatures: () => ({ publicKeys: [] }),
      run: () => ({ pool: { connect: () => Promise.reject(new Error('unused')) }, store: held, newId: () => 'run-id' }),
    });
    return { made, calls, failures };
  };

  it('says it has started before it looks, and how many months it kept when it is done', async () => {
    const { made, calls } = task({});
    await made.run();
    expect(calls).toEqual(['start', 'end 0']);
  });

  it('leaves no result when the months cannot be listed', async () => {
    const { made, calls, failures } = task({ expiredMonths: () => Promise.reject(new Error('down')) });
    await expect(made.run()).rejects.toThrow('the audit retention could not be run');
    expect(calls).toEqual(['start']);
    expect(failures).toEqual(['audit.retention_failed']);
  });

  it('looks at no month when it cannot say it has started', async () => {
    let listed = false;
    const { made } = task({
      recordStart: () => Promise.reject(new Error('read only')),
      expiredMonths: () => {
        listed = true;
        return Promise.resolve([]);
      },
    });
    await expect(made.run()).rejects.toThrow('the audit retention could not be run');
    expect(listed).toBe(false);
  });
});
