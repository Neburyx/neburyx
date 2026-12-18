import type { AnalysisRunner } from '@neburyx-kit/agent-kit';
import { parseAuditDetail } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS, type AnalysisSettings } from '@neburyx/ee-assistant-agent';
import { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHAPES, analysisRig, heavyGraph, link, node, rolesOf, runnerFor, type Shape } from '../testing/analysis-rig.js';
import { workerLedger } from '../testing/worker-ledger.js';
import type { AnalysisInput } from './analysis-input.js';

vi.setConfig({ testTimeout: 60000 });

const HEAVY = { ...ANALYSIS_LIMIT_DEFAULTS, maxElements: 10000, maxEdges: 50000, maxSteps: 50000000, maxPathLength: 8, maxCycles: 100000, deadlineMs: 30000 };
const settingsOf = (over: Partial<typeof HEAVY> = {}, maxWorkers = 1): AnalysisSettings => ({ limits: { ...HEAVY, ...over }, maxWorkers });
const workers = (): number => process.getActiveResourcesInfo().filter((name) => name === 'MessagePort').length;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const idle = async (): Promise<number> => {
  for (let waited = 0; waited < 2000 && workers() > 0; waited += 10) await sleep(10);
  return workers();
};
const stepOf = (events: readonly { readonly detail?: unknown }[], index = 0) => parseAuditDetail(events[index]?.detail).step;

const QUEUED_DEADLINE_MS = 10;
/** A worker module that says it is ready once it listens for the test's release, waits for that release and only then becomes the kit's own analysis worker, so a run holds its slot for as long as the test needs. */
const latchedWorker = (): { readonly url: URL; readonly ready: Promise<void>; readonly release: () => void; readonly close: () => void } => {
  const name = `analysis-latch-${randomUUID()}`;
  const real = new URL('./analysis-worker.js', import.meta.resolve('@neburyx-kit/graph-analysis'));
  const source = `const latch = new BroadcastChannel(${JSON.stringify(name)});\nconst released = new Promise((resolve) => { latch.onmessage = (event) => { if (event.data === 'release') { latch.close(); resolve(); } }; });\nlatch.postMessage('ready');\nawait released;\nawait import(${JSON.stringify(real.href)});\n`;
  const channel = new BroadcastChannel(name);
  const ready = new Promise<void>((resolve) => {
    channel.onmessage = (event: MessageEvent) => {
      if (event.data === 'ready') resolve();
    };
  });
  return { url: new URL(`data:text/javascript,${encodeURIComponent(source)}`), ready, release: () => channel.postMessage('release'), close: () => channel.close() };
};
const DISPLAY_CUTS = ['groups-cut', 'members-cut'];
const COOPERATIVE_SIZE = [300, 1500] as const;
/** The cycles a cooperative run finds before it stops partial in the test of a separate request: about a second on a laptop, long enough to hold the run open while the request is made. */
const COOPERATIVE_CYCLES = 20000;
const WORKER_SIZE = [1000, 20000] as const;
const small = (s: Shape) => {
  const nodes = Array.from({ length: 3 }, (_, index) => node(s.party, `n${index}`));
  return { nodes, edges: nodes.map((from, index) => link(s.plainRel, from, nodes[(index + 1) % 3] as (typeof nodes)[number], `e${index}`)) };
};

const inputs = new Map<string, Promise<AnalysisInput>>();
/** The input of a heavy synthetic graph of one shape, read once through the gate and handed to every run of the file. */
const heavyInput = (s: Shape, [size, links]: readonly [number, number]): Promise<AnalysisInput> => {
  const key = `${s.name}:${size}:${links}`;
  const held = inputs.get(key) ?? analysisRig({ ...heavyGraph(s.party, s.plainRel, size, links), roles: rolesOf(s), settings: settingsOf() }).input();
  inputs.set(key, held);
  return held;
};

let origin = '';
const server = createServer((_request, response) => response.end('ok'));
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const otherRequest = async (): Promise<number> => {
  const started = performance.now();
  expect(await (await fetch(origin)).text()).toBe('ok');
  return performance.now() - started;
};

describe.each(SHAPES)('an analysis cancelled after it has started, $name', (s) => {
  it('stops a cooperative run at a checkpoint when the turn is cancelled: refused with cancelled, no finding, the step recorded as cancelled and never as completed', async () => {
    const preset = await heavyInput(s, COOPERATIVE_SIZE);
    const abort = new AbortController();
    const rig = analysisRig({ nodes: [], edges: [], preset, roles: rolesOf(s), settings: settingsOf(), signal: abort.signal, afterInput: () => void setTimeout(() => abort.abort(), 100) });
    const started = performance.now();
    const { result } = await rig.call('find_cycles', { maxLength: 8 });
    expect(result).toEqual({ status: 'refused', code: 'cancelled' });
    expect(performance.now() - started).toBeLessThan(4000);
    expect(rig.events).toHaveLength(1);
    expect(stepOf(rig.events)).toMatchObject({ tool: 'find_cycles', outcome: 'cancelled', codes: ['cancelled'] });
    expect(rig.events[0]?.result).toBe('partial');
  });

  it('terminates the worker of a synchronous run before the tool answers: the worker count is back at its prior value, and the one worker of the runner is free for the next run', async () => {
    const preset = await heavyInput(s, WORKER_SIZE);
    const abort = new AbortController();
    await idle();
    const ledger = workerLedger();
    const before = ledger.live();
    let during = 0;
    const rig = analysisRig({ nodes: [], edges: [], preset, roles: rolesOf(s), settings: settingsOf(), signal: abort.signal, afterInput: () => void ledger.whenLive(before + 1).then(() => ((during = ledger.live()), abort.abort())) });
    const { result } = await rig.call('rank_and_group', { measure: 'degree' });
    const after = ledger.live();
    ledger.stop();
    expect(result).toEqual({ status: 'refused', code: 'cancelled' });
    expect(ledger.peak()).toBeGreaterThanOrEqual(1);
    expect(during).toBe(before + 1);
    expect(after).toBe(before);
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'cancelled', codes: ['cancelled'] });
    const next = analysisRig({ ...small(s), roles: rolesOf(s), settings: settingsOf() });
    const waited = performance.now();
    expect((await next.call('rank_and_group', {})).result.status).toBe('ok');
    expect(performance.now() - waited).toBeLessThan(2000);
  });

  it('stops a centrality run within one batch of 256 units of the step count at the cancel', async () => {
    const input = await heavyInput(s, [2000, 10000]);
    if (input.status !== 'ok') throw new Error('the input was not read');
    const abort = new AbortController();
    let atCancel: number | undefined;
    let last = 0;
    const result = await runnerFor(settingsOf()).run({
      algorithm: 'betweenness_centrality',
      version: '1.0.0',
      projection: input.projection,
      signal: abort.signal,
      onProgress: ({ steps }) => {
        last = steps;
        if (atCancel === undefined && steps >= 5000) {
          atCancel = steps;
          abort.abort();
        }
      },
    });
    expect(atCancel).toBeDefined();
    expect(result.completion).toEqual({ status: 'refused', code: 'cancelled' });
    expect(result.findings).toEqual([]);
    expect(last - (atCancel ?? 0)).toBeLessThanOrEqual(256);
  });

  it('refuses a cooperative run with the deadline code when its deadline passes after it started, and leaves no worker', async () => {
    const preset = await heavyInput(s, COOPERATIVE_SIZE);
    const before = await idle();
    const rig = analysisRig({ nodes: [], edges: [], preset, roles: rolesOf(s), settings: settingsOf({ deadlineMs: 300 }) });
    const { result } = await rig.call('find_cycles', { maxLength: 8 });
    expect(result).toEqual({ status: 'refused', code: 'deadline' });
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'refused', codes: ['deadline'] });
    expect(await idle()).toBe(before);
  });

  it('refuses a synchronous run when its deadline passes, with the worker count back at its prior value, and leaves rank_and_group partial where exactly one of its two runs was stopped', async () => {
    const preset = await heavyInput(s, WORKER_SIZE);
    const before = await idle();
    const seen: string[] = [];
    for (const deadlineMs of [20, 100, 150, 200, 250]) {
      const rig = analysisRig({ nodes: [], edges: [], preset, roles: rolesOf(s), settings: settingsOf({ deadlineMs }) });
      const { result } = await rig.call('rank_and_group', { measure: 'degree' });
      const output = result.output as { groupsDone: boolean; rankingDone: boolean } | undefined;
      const stopCodes = ((result.omitted ?? []) as { code: string }[]).map((entry) => entry.code).filter((code) => !DISPLAY_CUTS.includes(code));
      seen.push(result.status === 'refused' ? `refused:${String(result.code)}` : result.status === 'partial' ? `partial:${output?.rankingDone !== output?.groupsDone ? 'one' : stopCodes.length === 0 ? 'cut' : 'both'}` : `ok:${output?.groupsDone}`);
      expect(stepOf(rig.events)?.outcome).toBe(result.status);
    }
    expect(seen[0]).toBe('refused:deadline');
    for (const state of seen) expect(['refused:deadline', 'partial:one', 'partial:cut']).toContain(state);
    expect(await idle()).toBe(before);
  });

  it('leaves flow_summary partial with rapid-movement-deadline when too little time is left for its second run', async () => {
    const [a, b, z] = ['A', 'B', 'Z'].map((id) => node(s.party, id)) as [ReturnType<typeof node>, ReturnType<typeof node>, ReturnType<typeof node>];
    let now = 0;
    const rig = analysisRig({ nodes: [a, b, z], edges: [link(s.rel, a, z, 'E1'), link(s.rel, b, z, 'E2')], roles: rolesOf(s), clock: () => (now += ANALYSIS_LIMIT_DEFAULTS.deadlineMs) });
    const { result } = await rig.call('flow_summary', { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 60 });
    expect(result.status).toBe('partial');
    expect((result.omitted as { code: string }[]).map((entry) => entry.code)).toContain('rapid-movement-deadline');
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'partial', codes: expect.arrayContaining(['rapid-movement-deadline']) });
  });
});

describe.each(SHAPES)('a separate request while an analysis is running, $name', (s) => {
  it('resolves while a cooperative analysis over a heavy projection is still running (its result arrives later), which exercises the work between checkpoints', async () => {
    const preset = await heavyInput(s, COOPERATIVE_SIZE);
    const alone = await otherRequest();
    let ready: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (ready = resolve));
    // the run ends at its own cycle limit, so how long it takes is the work of 20000 cycles and not a wall-clock deadline; the full 100000 took more than the test's own timeout on a runner a few times slower than a laptop
    const rig = analysisRig({ nodes: [], edges: [], preset, roles: rolesOf(s), settings: settingsOf({ maxCycles: COOPERATIVE_CYCLES }), afterInput: () => ready() });
    let finished = false;
    const running = rig.call('find_cycles', { maxLength: 8 }).then((answer) => ((finished = true), answer));
    await started;
    await sleep(50);
    const during = await otherRequest();
    expect(finished).toBe(false);
    expect(during).toBeLessThan(alone + 1000);
    expect((await running).result.status).toBe('partial');
  }, 30000);

  it('resolves while a synchronous analysis runs in its worker, and the analysis answers after the request did', async () => {
    const preset = await heavyInput(s, WORKER_SIZE);
    const ledger = workerLedger();
    let ready: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (ready = resolve));
    const rig = analysisRig({ nodes: [], edges: [], preset, roles: rolesOf(s), settings: settingsOf(), afterInput: () => ready() });
    let finished = false;
    const running = rig.call('rank_and_group', { measure: 'degree' }).then((answer) => ((finished = true), answer));
    await started;
    await ledger.whenLive(1);
    const during = await otherRequest();
    expect(finished).toBe(false);
    ledger.stop();
    expect(during).toBeLessThan(1000);
    const answered = (await running).result;
    expect(answered.status).toBe('partial');
    expect(((answered.omitted ?? []) as { code: string }[]).map((entry) => entry.code).every((code) => DISPLAY_CUTS.includes(code))).toBe(true);
  }, 30000);
});

describe.each(SHAPES)('more analyses than workers, $name', (s) => {
  const projectionOf = async () => {
    const input = await heavyInput(s, WORKER_SIZE);
    if (input.status !== 'ok') throw new Error('the input was not read');
    return input.projection;
  };
  const community = (settings: AnalysisSettings, projection: Awaited<ReturnType<typeof projectionOf>>, signal?: AbortSignal, deadlineMs?: number) =>
    runnerFor(settings).run({ algorithm: 'louvain_communities', version: '1.0.0', projection, ...(signal === undefined ? {} : { signal }), ...(deadlineMs === undefined ? {} : { limits: { deadlineMs } }) });
  let ledger = workerLedger();
  beforeEach(async () => {
    ledger.stop();
    await idle();
    ledger = workerLedger();
  });
  afterAll(() => ledger.stop());

  it('runs exactly the runner\'s bound at once and never more, and a waiting run counts its wait against its own deadline', async () => {
    const projection = await projectionOf();
    const latch = latchedWorker();
    const hold = new AbortController();
    try {
      const runner = analysisRunnerForTest(settingsOf(), () => 0, latch.url);
      const run = (deadlineMs?: number, signal?: AbortSignal) => runner.run({ algorithm: 'louvain_communities', version: '1.0.0', projection, ...(signal === undefined ? {} : { signal }), ...(deadlineMs === undefined ? {} : { limits: { deadlineMs } }) });
      let firstDone = false;
      const first = run(undefined, hold.signal).then((result) => ((firstDone = true), result));
      expect(await Promise.race([latch.ready.then(() => 'ready'), first.then(() => 'settled', () => 'settled')])).toBe('ready');
      const queuedAt = performance.now();
      const waiting = await run(QUEUED_DEADLINE_MS);
      expect(performance.now() - queuedAt).toBeGreaterThanOrEqual(QUEUED_DEADLINE_MS - 2);
      expect(firstDone).toBe(false);
      expect(ledger.live()).toBe(1);
      expect(ledger.peak()).toBe(1);
      expect(waiting.completion).toEqual({ status: 'refused', code: 'deadline' });
      latch.release();
      expect((await first).completion.status).toBe('complete');
      expect(ledger.peak()).toBe(1);
      expect(ledger.live()).toBe(0);
    } finally {
      hold.abort();
      latch.close();
    }
  });

  it('runs two at once when the runner is allowed two, and never more', async () => {
    const settings = settingsOf({}, 2);
    const projection = await projectionOf();
    const runs = [community(settings, projection), community(settings, projection), community(settings, projection)];
    await ledger.whenLive(2);
    const done = await Promise.all(runs);
    expect(done.map((result) => result.completion.status)).toEqual(['complete', 'complete', 'complete']);
    expect(ledger.peak()).toBe(2);
    expect(ledger.live()).toBe(0);
  }, 120000);

  it('starts no run after its turn was cancelled: the waiting run answers cancelled at once and the bound still holds', async () => {
    const projection = await projectionOf();
    const second = new AbortController();
    const first = community(settingsOf(), projection);
    await ledger.whenLive(1);
    const waiting = community(settingsOf(), projection, second.signal);
    second.abort();
    const started = performance.now();
    expect((await waiting).completion).toEqual({ status: 'refused', code: 'cancelled' });
    expect(performance.now() - started).toBeLessThan(2000);
    expect((await first).completion.status).toBe('complete');
    expect(ledger.peak()).toBe(1);
    expect(ledger.live()).toBe(0);
  }, 60000);
});

describe.each(SHAPES)('a finished analysis, $name', (s) => {
  it('is returned unchanged when the cancel arrives after it finished, and the next step is then refused as cancelled', async () => {
    const abort = new AbortController();
    const rig = analysisRig({ ...small(s), roles: rolesOf(s), settings: settingsOf(), signal: abort.signal });
    const first = await rig.call('find_cycles', {});
    abort.abort();
    expect(first.result.status).toBe('ok');
    expect(stepOf(rig.events, 0)).toMatchObject({ outcome: 'ok' });
    expect(JSON.parse(first.text.split('\n')[0] ?? '')).toEqual(first.result);
    const second = await rig.call('find_cycles', {});
    expect(second.result).toEqual({ status: 'refused', code: 'cancelled' });
  });
});

describe.each(SHAPES)('a plan of several steps whose run is cancelled or denied, $name', (s) => {
  const counted = (settings: AnalysisSettings) => {
    const runner = runnerFor(settings);
    const calls: string[] = [];
    const wrapped: AnalysisRunner = { run: async (request) => (calls.push(request.algorithm), runner.run(request)) };
    return { wrapped, calls };
  };
  const steps: readonly [string, Record<string, unknown>][] = [['find_cycles', {}], ['rank_and_group', {}], ['find_cycles', { increasingTime: true }]];

  it('starts no later analysis step once the run is cancelled: each is refused as cancelled with its own event, and no analysis, input read or gate call is made', async () => {
    const settings = settingsOf();
    const { wrapped, calls } = counted(settings);
    const abort = new AbortController();
    const rig = analysisRig({ ...small(s), roles: rolesOf(s), settings, signal: abort.signal, runner: wrapped });
    const answers = [];
    for (const [index, [name, args]] of steps.entries()) {
      if (index === 1) abort.abort();
      answers.push((await rig.call(name, args)).result);
    }
    expect(answers.map((answer) => answer.status)).toEqual(['ok', 'refused', 'refused']);
    expect(answers.slice(1)).toEqual([{ status: 'refused', code: 'cancelled' }, { status: 'refused', code: 'cancelled' }]);
    expect(calls).toHaveLength(1);
    expect(rig.reads).toHaveLength(1);
    expect(rig.events.map((event) => stepOf([event])?.outcome)).toEqual(['ok', 'refused', 'refused']);
    expect(rig.events.slice(1).map((event) => stepOf([event])?.codes)).toEqual([['cancelled'], ['cancelled']]);
    expect(rig.events.slice(1).map((event) => stepOf([event])?.cost)).toEqual([{ reads: 0, pages: 0, rows: 0, timeMs: 0 }, { reads: 0, pages: 0, rows: 0, timeMs: 0 }]);
  });

  it('starts no later analysis step once the turn\'s time is spent', async () => {
    const settings = settingsOf();
    const { wrapped, calls } = counted(settings);
    const deadline = new AbortController();
    const rig = analysisRig({ ...small(s), roles: rolesOf(s), settings, deadline: deadline.signal, runner: wrapped });
    expect((await rig.call('find_cycles', {})).result.status).toBe('ok');
    deadline.abort();
    const later = await rig.call('rank_and_group', {});
    expect(later.text).toContain('Not run');
    expect(calls).toHaveLength(1);
    expect(stepOf(rig.events, 1)).toMatchObject({ outcome: 'over-ceiling', ceiling: 'time' });
  });
});

describe.each(SHAPES)('the end of an analysis step, $name', (s) => {
  const WINDOW = { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 60 };
  const real = (): AnalysisRunner => runnerFor(settingsOf());
  const sharing = () => {
    const holders = ['H1', 'H2', 'H3'].map((id) => node(s.party, id));
    const [first, second, third] = holders as [ReturnType<typeof node>, ReturnType<typeof node>, ReturnType<typeof node>];
    const identifiers = [node(s.ident, 'I1', [{ key: s.number, value: '1', dataClass: 'text', masked: false }]), node(s.ident, 'I2', [{ key: s.number, value: '1', dataClass: 'text', masked: false }]), node(s.otherIdent, 'J1', [{ key: s.number, value: '2', dataClass: 'text', masked: false }])] as [ReturnType<typeof node>, ReturnType<typeof node>, ReturnType<typeof node>];
    const roles = rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: 'phone' }, { entityType: s.otherIdent, valueProperty: s.number, valueClass: 'email' }] });
    return { nodes: [...holders, ...identifiers], edges: [link(s.plainRel, first, identifiers[0], 'u1'), link(s.plainRel, second, identifiers[1], 'u2'), link(s.plainRel, third, identifiers[2], 'u3')], roles };
  };

  it('is a refusal with the code cancelled when the request is cancelled while the input is being read, with no run started', async () => {
    const abort = new AbortController();
    const calls: string[] = [];
    const rig = analysisRig({ ...small(s), roles: rolesOf(s), settings: settingsOf(), signal: abort.signal, reader: () => (abort.abort(), Promise.reject(new Error('stopped'))), runner: { run: async (request) => (calls.push(request.algorithm), real().run(request)) } });
    const { result } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'refused', code: 'cancelled' });
    expect(calls).toEqual([]);
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'cancelled', codes: ['cancelled'] });
  });

  it('is a refusal with the code deadline, never cancelled, when the turn\'s time is spent while the analysis computes, and leaves no worker', async () => {
    const preset = await heavyInput(s, WORKER_SIZE);
    const deadline = new AbortController();
    await idle();
    const ledger = workerLedger();
    const before = ledger.live();
    let during = 0;
    const rig = analysisRig({ nodes: [], edges: [], preset, roles: rolesOf(s), settings: settingsOf(), deadline: deadline.signal, afterInput: () => void ledger.whenLive(before + 1).then(() => ((during = ledger.live()), deadline.abort())) });
    const { result } = await rig.call('rank_and_group', { measure: 'degree' });
    const after = ledger.live();
    ledger.stop();
    expect(result).toEqual({ status: 'refused', code: 'deadline' });
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'deadline', codes: ['deadline'] });
    expect(during).toBe(before + 1);
    expect(after).toBe(before);
  });

  it('is a refusal with no finding when the request is cancelled between the keys of shared_identifiers, after one key completed', async () => {
    const abort = new AbortController();
    let runs = 0;
    const runner: AnalysisRunner = {
      run: async (request) => {
        runs += 1;
        const done = await real().run(request);
        if (runs < 2) return done;
        abort.abort();
        return { ...done, findings: [], completion: { status: 'refused', code: 'cancelled' } };
      },
    };
    const { roles, ...fixture } = sharing();
    const rig = analysisRig({ ...fixture, roles, settings: settingsOf(), signal: abort.signal, runner });
    const { result, text } = await rig.call('shared_identifiers', { basis: 'both' });
    expect(runs).toBe(2);
    expect(result).toEqual({ status: 'refused', code: 'cancelled' });
    expect(text).not.toContain('"groups"');
    expect(stepOf(rig.events)).toMatchObject({ outcome: 'cancelled', codes: ['cancelled'] });
    expect(rig.coverage.records()).toEqual([]);
  });

  it('starts no further key of shared_identifiers once the request was cancelled after a completed one', async () => {
    const abort = new AbortController();
    let runs = 0;
    const runner: AnalysisRunner = { run: async (request) => ((runs += 1), abort.abort(), real().run({ ...request, signal: undefined })) };
    const { roles, ...fixture } = sharing();
    const rig = analysisRig({ ...fixture, roles, settings: settingsOf(), signal: abort.signal, runner });
    const { result } = await rig.call('shared_identifiers', { basis: 'both' });
    expect(runs).toBe(1);
    expect(result).toEqual({ status: 'refused', code: 'cancelled' });
  });

  it('stops an active step and every later step when access is withdrawn during it: a stand-in for a denial aborts the turn', async () => {
    const preset = await heavyInput(s, COOPERATIVE_SIZE);
    const denial = new AbortController();
    const calls: string[] = [];
    const rig = analysisRig({ nodes: [], edges: [], preset, roles: rolesOf(s), settings: settingsOf(), signal: denial.signal, runner: { run: async (request) => (calls.push(request.algorithm), real().run(request)) }, afterInput: () => void setTimeout(() => denial.abort(), 60) });
    const active = await rig.call('find_cycles', { maxLength: 8 });
    expect(active.result).toEqual({ status: 'refused', code: 'cancelled' });
    const started = calls.length;
    for (const name of ['rank_and_group', 'find_cycles']) expect((await rig.call(name, {})).result).toEqual({ status: 'refused', code: 'cancelled' });
    expect(calls).toHaveLength(started);
    expect(rig.inputs).toHaveLength(1);
    expect(rig.events.map((event) => stepOf([event])?.codes)).toEqual([['cancelled'], ['cancelled'], ['cancelled']]);
  });

  describe('a cancel that arrives as the runner returns, the declared behaviour of the library\'s tools', () => {
    const lateAbort = (abort: AbortController): AnalysisRunner => ({ run: async (request) => { const done = await real().run(request); abort.abort(); return done; } });
    const cases: readonly [string, Record<string, unknown>, 'ok' | 'refused'][] = [
      ['find_cycles', {}, 'ok'],
      ['shared_identifiers', {}, 'ok'],
      ['rank_and_group', {}, 'refused'],
      ['flow_summary', WINDOW, 'refused'],
    ];

    const afterLast = (abort: AbortController, total: number): AnalysisRunner => {
      let runs = 0;
      return { run: async (request) => { const done = await real().run(request); runs += 1; if (runs === total) abort.abort(); return done; } };
    };
    const finished: readonly [string, number, 'ok' | 'refused', Record<string, unknown>][] = [
      ['find_cycles', 1, 'ok', {}],
      ['shared_identifiers', 1, 'ok', {}],
      ['flow_summary', 2, 'ok', WINDOW],
      ['rank_and_group', 2, 'ok', {}],
    ];

    it.each(finished)('%s: a cancel after all of its %s computations finished, before delivery, gives %s as the library gives it', async (name, total, status, args) => {
      const abort = new AbortController();
      const rig = analysisRig({ ...small(s), roles: rolesOf(s), settings: settingsOf(), signal: abort.signal, runner: afterLast(abort, total) });
      const { result } = await rig.call(name, args);
      expect(abort.signal.aborted).toBe(true);
      expect(result.status).toBe(status);
      if (status === 'refused') expect(result).toEqual({ status: 'refused', code: 'cancelled' });
      expect(stepOf(rig.events)).toMatchObject({ outcome: status });
    });

    it.each(cases)('%s: answers %s as the library gives it, with a refusal that holds no finding', async (name, args, status) => {
      const abort = new AbortController();
      const rig = analysisRig({ ...small(s), roles: rolesOf(s), settings: settingsOf(), signal: abort.signal, runner: lateAbort(abort) });
      const { result } = await rig.call(name, args);
      expect(result.status).toBe(status);
      if (status === 'refused') expect(result).toEqual({ status: 'refused', code: 'cancelled' });
      expect(stepOf(rig.events)).toMatchObject({ outcome: status === 'refused' ? 'cancelled' : status });
    });
  });
});
