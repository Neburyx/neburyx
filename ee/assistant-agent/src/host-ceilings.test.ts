import type { ReadResult } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { ELEMENT, hostRig, keysTool, reading } from './testing/host-rig.js';
import { parseAuditDetail, type AuditEvent } from '@neburyx/contracts';
import { CeilingSettingError } from './host-ceilings.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (name: string, args: Record<string, unknown>) => ({ callId: 'c-1', name, args });
const valid = { entities: [ELEMENT], relationships: [] };
const stepsOf = (events: readonly AuditEvent[]) => events.map((event) => parseAuditDetail(event.detail).step);
const page = (n: number): ReadResult => ({
  status: 'ok',
  elements: [],
  coverage: { scope: 'page', retrieved: { quality: 'exact', value: 1, scope: 'page' }, notRetrieved: { quality: 'lowerBound', value: 1, scope: 'not-retrieved' }, uncounted: 0 },
  continuation: `next-${n}`,
});
const pagedReader = () => {
  const requests: unknown[] = [];
  return { requests, reader: { read: async (request: unknown): Promise<ReadResult> => (requests.push(request), page(requests.length)) } };
};

describe('the ceilings of the host dispatch are checked when it is built', () => {
  it('refuses to build a dispatch whose ceiling is above the server ceiling, naming the setting', () => {
    expect(() => hostRig({}, { ceilings: { steps: 4, reads: 6, pages: 21, concurrentReads: 1, references: 100, hops: 4 } })).toThrow(CeilingSettingError);
    expect(() => hostRig({}, { ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 3, references: 100, hops: 4 } })).toThrow(expect.objectContaining({ setting: 'CONCURRENT' }));
  });
});


describe('a limit within the schema bound and above the ceiling is clamped, never raised', () => {
  it('runs the tool at the clamped value and says so', async () => {
    const seen: Record<string, unknown>[] = [];
    const { dispatch, events } = hostRig();
    dispatch.addTool({ ...keysTool(seen), clamps: [{ argument: 'limit', ceiling: 'rows', max: 10 }] });
    const text = await dispatch.dispatch(call('count_keys', { keys: ['a'], limit: 50 }), control());
    expect(seen).toEqual([{ keys: ['a'], limit: 10 }]);
    expect(text).toContain('Limit clamped: limit 50 to 10 (the rows ceiling)');
    expect(stepsOf(events)[0]).toMatchObject({ outcome: 'ok' });
    seen.length = 0;
    await dispatch.dispatch(call('count_keys', { keys: ['a'], limit: 5 }), control());
    expect(seen).toEqual([{ keys: ['a'], limit: 5 }]);
  });

  it('refuses a value above the schema bound as invalid arguments, with no run', async () => {
    const seen: Record<string, unknown>[] = [];
    const { dispatch } = hostRig();
    dispatch.addTool(keysTool(seen));
    expect(JSON.parse(await dispatch.dispatch(call('count_keys', { keys: ['a'], limit: 500 }), control()))).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(seen).toEqual([]);
  });
});

describe('a ceiling reached is reported as reached, and nothing runs past it', () => {
  it('stops at the steps ceiling: the last step says so and sets the answer-only switch, the next step is over the ceiling with no gate call', async () => {
    const { dispatch, events, calls } = hostRig({}, { ceilings: { steps: 2, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 } });
    const shared = control();
    await dispatch.dispatch(call('get_elements', valid), shared);
    const last = await dispatch.dispatch(call('get_elements', valid), shared);
    expect(last).toContain('Ceiling reached: steps (2)');
    expect(shared.answerOnly).toBe(true);
    const refused = await dispatch.dispatch(call('get_elements', valid), control());
    expect(refused).toContain('steps limit of this turn was reached');
    expect(refused).toContain('unknown, never counted as none');
    expect(calls.readElements).toHaveLength(2);
    expect(stepsOf(events).map((step) => step?.outcome)).toEqual(['ok', 'ok', 'over-ceiling']);
    expect(stepsOf(events)[2]).toMatchObject({ ceiling: 'steps', cost: { reads: 0 } });
  });

  it('stops paging at the pages ceiling, charges every page once and reports the pages ceiling reached, never completed', async () => {
    const { reader, requests } = pagedReader();
    const { dispatch, events } = hostRig({}, { reader });
    const text = await dispatch.dispatch(call('get_elements', valid), control());
    expect(requests).toHaveLength(5);
    expect(text).toContain('Ceiling reached: pages (5)');
    expect(JSON.parse(text.split('\n')[0] ?? '')).toMatchObject({ status: 'partial' });
    expect(stepsOf(events)[0]).toMatchObject({ outcome: 'partial', cost: { reads: 5, pages: 5 }, coverage: expect.arrayContaining(['lowerBound']) });
    expect(JSON.stringify(stepsOf(events)[0]?.coverage)).not.toContain('exact","exact');
  });

  it('charges every page to the turn budget, which is one for the whole turn: a second step cannot pass the pages ceiling the first one reached, makes no gate call and is refused', async () => {
    const { reader, requests } = pagedReader();
    const { dispatch, events } = hostRig({}, { reader, ceilings: { steps: 4, reads: 20, pages: 5, concurrentReads: 1, references: 100, hops: 4 } });
    await dispatch.dispatch(call('get_elements', valid), control());
    expect(requests).toHaveLength(5);
    const second = await dispatch.dispatch(call('get_elements', valid), control());
    expect(requests).toHaveLength(5);
    expect(JSON.parse(second.split('\n')[0] ?? '')).toMatchObject({ status: 'refused' });
    expect(stepsOf(events)[1]).toMatchObject({ cost: { pages: 0 } });
  });

  it('shares the turn budget between steps below the ceiling: two steps together never pass it', async () => {
    const { reader, requests } = pagedReader();
    const { dispatch } = hostRig({}, { reader, ceilings: { steps: 4, reads: 20, pages: 7, concurrentReads: 1, references: 100, hops: 4 } });
    await dispatch.dispatch(call('get_elements', valid), control());
    await dispatch.dispatch(call('get_elements', valid), control());
    expect(requests).toHaveLength(7);
  });

  it('stops at the rows ceiling and says so', async () => {
    const { dispatch, calls } = hostRig({}, { ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4, rows: 1 } });
    expect(await dispatch.dispatch(call('get_elements', valid), control())).toContain('Ceiling reached: rows (1)');
    expect(await dispatch.dispatch(call('get_elements', valid), control())).toContain('rows limit of this turn was reached');
    expect(calls.readElements).toHaveLength(1);
  });

  it('refuses a step before it is dispatched when it would pass a per-run ceiling counted with the usage the caller gives', async () => {
    let usage = { steps: 2, reads: 0, rows: 0 };
    const { dispatch, calls, events } = hostRig({}, { runCeilings: { steps: 3 }, usage: () => usage });
    await dispatch.dispatch(call('get_elements', valid), control());
    expect(await dispatch.dispatch(call('get_elements', valid), control())).toContain('run-steps limit');
    expect(calls.readElements).toHaveLength(1);
    expect(stepsOf(events)[1]).toMatchObject({ outcome: 'over-ceiling', ceiling: 'run-steps' });
    usage = { steps: 0, reads: 5, rows: 0 };
    const reads = hostRig({}, { runCeilings: { reads: 5 }, usage: () => usage });
    expect(await reads.dispatch.dispatch(call('get_elements', valid), control())).toContain('run-reads limit');
    expect(reads.calls.readElements).toHaveLength(0);
  });

  it('refuses a read over the concurrent reads ceiling with no gate call, and runs no more at once than the ceiling', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { dispatch, calls, events } = hostRig({ reading: async () => (await held, { nodes: [], edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'relationships' }, uncounted: 0 }) });
    const first = dispatch.dispatch(call('get_elements', valid), control());
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    const second = await dispatch.dispatch(call('get_elements', valid), control());
    expect(second).toContain('concurrent-reads limit');
    expect(calls.readElements).toHaveLength(1);
    release();
    await first;
    expect(stepsOf(events).map((step) => step?.outcome)).toEqual(['over-ceiling', 'ok']);
  });

  it('counts the reads of a tool that reads by references against the per-run and concurrent ceilings', async () => {
    const key = JSON.stringify(['node', 'src-1', 'Item', 'a-1']);
    const runLimited = hostRig({}, { runCeilings: { reads: 1 }, usage: () => ({ steps: 0, reads: 0, rows: 0 }) });
    runLimited.dispatch.addTool({ ...keysTool(), references: { argument: 'keys' } });
    await runLimited.dispatch.dispatch(call('get_elements', valid), control());
    expect(await runLimited.dispatch.dispatch(call('count_keys', { keys: [key] }), control())).toContain('run-reads limit');
    expect(runLimited.calls.readElements).toHaveLength(1);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const rig = hostRig({ reading: async () => (await held, reading()) });
    rig.dispatch.addTool({ ...keysTool(), references: { argument: 'keys' } });
    const first = rig.dispatch.dispatch(call('count_keys', { keys: [key] }), control());
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    expect(await rig.dispatch.dispatch(call('count_keys', { keys: [key] }), control())).toContain('concurrent-reads limit');
    expect(rig.calls.readElements).toHaveLength(1);
    release();
    await first;
  });

  it('names the limit that stopped a step in the step entry: a per-run ceiling, a read budget reached inside a multi-page step, and a concurrent read', async () => {
    const steps = hostRig({}, { runCeilings: { steps: 1 }, usage: () => ({ steps: 1, reads: 0, rows: 0 }) });
    expect((await steps.dispatch.run(call('get_elements', valid), control())).entry.limit).toBe('run-steps');
    const { reader } = pagedReader();
    const paged = hostRig({}, { reader, runCeilings: { reads: 2 }, usage: () => ({ steps: 0, reads: 1, rows: 0 }) });
    const partial = await paged.dispatch.run(call('get_elements', valid), control());
    expect([partial.outcome, partial.entry.limit]).toEqual(['partial', 'reads']);
    const plain = hostRig({});
    expect((await plain.dispatch.run(call('get_elements', valid), control())).entry.limit).toBeUndefined();
  });

  it('keeps in the step entry the ceiling a step\'s own read stopped at, apart from the limit that ends a run: a page limit and the read budget; none for a read that read all it asked for', async () => {
    const pages = hostRig({}, { reader: pagedReader().reader });
    const paged = await pages.dispatch.run(call('get_elements', valid), control());
    expect([paged.outcome, paged.entry.reached, paged.entry.limit]).toEqual(['partial', 'pages', undefined]);
    const budget = hostRig({}, { reader: pagedReader().reader, runCeilings: { reads: 2 }, usage: () => ({ steps: 0, reads: 1, rows: 0 }) });
    expect((await budget.dispatch.run(call('get_elements', valid), control())).entry.reached).toBe('reads');
    const plain = hostRig({});
    expect((await plain.dispatch.run(call('get_elements', valid), control())).entry.reached).toBeUndefined();
  });

  it('labels what a read stopped by the run read budget did not read a lower bound, though its last page counted it exact, and keeps a count other pages gave', async () => {
    const exactLeft = { ...page(1), coverage: { scope: 'page', retrieved: { quality: 'exact', value: 1, scope: 'page' }, notRetrieved: { quality: 'exact', value: 9, scope: 'not-retrieved' }, uncounted: 0 } } as ReadResult;
    const stopped = hostRig({}, { reader: { read: async () => exactLeft }, runCeilings: { reads: 2 }, usage: () => ({ steps: 0, reads: 1, rows: 0 }) });
    const ran = await stopped.dispatch.run(call('get_elements', valid), control());
    expect(JSON.parse(ran.text.split('\n')[0] ?? '')).toMatchObject({ status: 'partial', omitted: [{ code: 'budget' }], coverage: { notRetrieved: { quality: 'lowerBound', value: 9 } } });
    expect(ran.entry.coverage).toEqual(['exact', 'lowerBound']);
    expect(stepsOf(stopped.events)[0]?.coverage).toEqual(['exact', 'lowerBound']);
    const ended: ReadResult = { ...exactLeft, continuation: undefined } as ReadResult;
    const complete = hostRig({}, { reader: { read: async () => ended } });
    const whole = await complete.dispatch.run(call('get_elements', valid), control());
    expect(JSON.parse(whole.text.split('\n')[0] ?? '')).toMatchObject({ coverage: { notRetrieved: { quality: 'exact', value: 9 } } });
  });

  it('never lets a read follow more pages than the run has reads left', async () => {
    const { reader, requests } = pagedReader();
    const { dispatch, events } = hostRig({}, { reader, runCeilings: { reads: 2 }, usage: () => ({ steps: 0, reads: 1, rows: 0 }) });
    await dispatch.dispatch(call('get_elements', valid), control());
    expect(requests).toHaveLength(1);
    expect(dispatch.counts().reads).toBe(1);
    expect(stepsOf(events)[0]).toMatchObject({ outcome: 'partial' });
  });

  it('clamps a hop count to the hops ceiling and says so', async () => {
    const seen: Record<string, unknown>[] = [];
    const rig = hostRig();
    const tool = keysTool(seen);
    rig.dispatch.addTool({ ...tool, clamps: [{ argument: 'limit', ceiling: 'hops', max: 8 }] });
    const text = await rig.dispatch.dispatch(call('count_keys', { keys: ['k'], limit: 8 }), control());
    expect(seen).toEqual([{ keys: ['k'], limit: 4 }]);
    expect(text).toContain('limit 8 to 4 (the hops ceiling)');
  });

  it('refuses a hops ceiling above the product maximum or below one', () => {
    expect(() => hostRig({}, { ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 5 } })).toThrow(expect.objectContaining({ setting: 'HOPS' }));
    expect(() => hostRig({}, { ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 0 } })).toThrow(CeilingSettingError);
  });

  it('refuses a step once the turn deadline has passed, and a cancelled request stops the read that runs', async () => {
    const deadline = new AbortController();
    const { dispatch, calls, events } = hostRig({}, { deadline: deadline.signal });
    deadline.abort();
    expect(await dispatch.dispatch(call('get_elements', valid), control())).toContain('time limit');
    expect(calls.readElements).toHaveLength(0);
    expect(stepsOf(events)[0]).toMatchObject({ ceiling: 'time' });
    const cancel = new AbortController();
    const cancelled = hostRig({ signal: cancel.signal, reading: () => new Promise(() => undefined) });
    const running = cancelled.dispatch.dispatch(call('get_elements', valid), control());
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    cancel.abort(new Error('cancelled'));
    await expect(running).rejects.toThrow('cancelled');
  });

  it.each([
    ['the run’s Cancel', 'cancel', 'cancelled'],
    ['the run’s time limit', 'time', 'deadline'],
    ['any other stop', 'something else', 'failed'],
  ])('writes one event for a step stopped by %s, with the outcome the reason gives, and still rethrows', async (_name, reason, outcome) => {
    const stop = new AbortController();
    const { dispatch, events } = hostRig({ signal: stop.signal, reading: () => new Promise(() => undefined) });
    const running = dispatch.dispatch(call('get_elements', valid), control());
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    stop.abort(reason);
    await expect(running).rejects.toBeDefined();
    expect(stepsOf(events)).toHaveLength(1);
    expect(stepsOf(events)[0]).toMatchObject({ outcome });
  });

  it('fails closed with the audit refusal, not the stop, when the event of the stopped step cannot be written, and counts that step as unrecorded', async () => {
    const stop = new AbortController();
    const { dispatch, events } = hostRig({ signal: stop.signal, reading: () => new Promise(() => undefined) }, {}, 'rejects');
    const running = dispatch.dispatch(call('get_elements', valid), control());
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    stop.abort('cancel');
    await expect(running).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(events).toHaveLength(0);
    expect(dispatch.counts().unrecorded).toBe(1);
  });
});
