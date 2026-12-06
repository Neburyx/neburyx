import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAgentRuns, type StartInput, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS } from './model.js';
import { createMemoryAgentRunStore } from './run-store.js';
import { DEFAULT_WAIT_EXPIRY_MS, RUN_RANGES, RUN_VARIABLES, readRunSettings } from './settings.js';
import { rowEvidence } from './run-test-support.js';

const KEYS = ['reads', 'timeMs', 'steps', 'rows', 'references', 'waitExpiryMs'] as const;

describe('a run setting that the server does not allow', () => {
  const bad = (key: (typeof KEYS)[number]): readonly (readonly [string, string])[] => [
    ['above its ceiling', String(RUN_RANGES[key].max + 1)],
    ['below its floor', String(RUN_RANGES[key].min - 1)],
    ['not a whole number', '1.5'],
    ['not a number', 'SENTINEL-TEXT'],
    ['negative', '-3'],
    ['in an exponent form', '1e3'],
  ];

  it.each(KEYS.flatMap((key) => bad(key).map(([why, value]) => [key, why, value] as const)))('stops the start naming %s %s (%s) and no value', (key, _why, value) => {
    const read = readRunSettings({ [RUN_VARIABLES[key]]: value, NEBURYX_ASSISTANT_MAX_STEPS: 'SENTINEL-OTHER' });
    expect(read.ok).toBe(false);
    const problems = read.ok ? [] : read.problems;
    expect(problems).toEqual([`${RUN_VARIABLES[key]} must be a whole number from ${RUN_RANGES[key].min} to ${RUN_RANGES[key].max}`]);
    expect(problems.join(' ')).not.toContain('SENTINEL-OTHER');
  });

  it('reports every bad setting at once, each by its own name', () => {
    const read = readRunSettings({ [RUN_VARIABLES.reads]: '0', [RUN_VARIABLES.steps]: '101' });
    expect(read).toEqual({ ok: false, problems: expect.arrayContaining([expect.stringContaining(RUN_VARIABLES.reads), expect.stringContaining(RUN_VARIABLES.steps)]) });
  });
});

describe('the run settings', () => {
  it('have a default and a server ceiling each, and the defaults apply when nothing is set or the value is empty', () => {
    expect(readRunSettings({})).toEqual({ ok: true, settings: { limits: DEFAULT_RUN_LIMITS, waitExpiryMs: DEFAULT_WAIT_EXPIRY_MS, heavyStepPercent: 25 } });
    expect(readRunSettings({ [RUN_VARIABLES.reads]: '  ' })).toMatchObject({ ok: true, settings: { limits: { reads: DEFAULT_RUN_LIMITS.reads } } });
    for (const key of KEYS) expect(RUN_RANGES[key].min).toBeLessThan(RUN_RANGES[key].max);
    expect(DEFAULT_RUN_LIMITS.reads).toBeLessThanOrEqual(RUN_RANGES.reads.max);
    expect(DEFAULT_RUN_LIMITS.timeMs).toBeLessThanOrEqual(RUN_RANGES.timeMs.max);
    expect(DEFAULT_RUN_LIMITS.steps).toBeLessThanOrEqual(RUN_RANGES.steps.max);
    expect(DEFAULT_RUN_LIMITS.rows).toBeLessThanOrEqual(RUN_RANGES.rows.max);
    expect(DEFAULT_RUN_LIMITS.references).toBeLessThanOrEqual(RUN_RANGES.references.max);
    expect(DEFAULT_WAIT_EXPIRY_MS).toBe(600_000);
  });

  it('take a lowered value, a value at the ceiling and a value at the floor exactly, and are frozen', () => {
    const lowered = readRunSettings({ [RUN_VARIABLES.reads]: '10', [RUN_VARIABLES.timeMs]: String(RUN_RANGES.timeMs.max), [RUN_VARIABLES.steps]: '1' });
    expect(lowered).toMatchObject({ ok: true, settings: { limits: { reads: 10, timeMs: 300_000, steps: 1 } } });
    expect(Object.isFrozen(lowered.ok ? lowered.settings.limits : undefined)).toBe(true);
  });

  it('have no key for pages, concurrent reads, bytes or hops: those are the dispatch\'s own per-read bounds', () => {
    expect(Object.values(RUN_VARIABLES).filter((name) => /PAGES|CONCURRENT|BYTES|HOPS/.test(name))).toEqual([]);
  });

  it('are the limits a started run is given and stores: the lowered value, never the default or the ceiling', async () => {
    const read = readRunSettings({ [RUN_VARIABLES.reads]: '7', [RUN_VARIABLES.steps]: '3', [RUN_VARIABLES.timeMs]: '5000' });
    if (!read.ok) throw new Error('settings');
    const store = createMemoryAgentRunStore();
    const events: AuditEvent[] = [];
    const runs = createAgentRuns({
      store,
      runEvents: rowEvidence(store),
      durable: () => ({ record: (event: AuditEvent) => Promise.resolve(void events.push(event)) }) as unknown as AuditSink,
      queue: () => undefined,
      resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 's', mask: false, policyVersion: 'p', mappingVersion: 'm' } }),
      createDispatch: () => ({ run: () => Promise.reject(new Error('no step')), counts: () => ({ steps: 0, rows: 0, reads: 0, reached: undefined }), takeFailedStep: () => undefined }),
      limits: read.settings.limits,
    });
    const request = { principalId: '0192f000-0000-7000-8000-000000000001', principalRole: 'investigator', previewOn: true, traceId: 't' } as unknown as StartRequest;
    const started = await runs.start({ request, investigationId: '0192f000-0000-7000-8000-0000000000a1', descriptor: { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] }, plan: () => Promise.resolve('finished') });
    if (!started.ok) throw new Error('start');
    await started.settled;
    expect(store.rows.get(started.runId)?.limits).toEqual({ reads: 7, timeMs: 5000, steps: 3, rows: DEFAULT_RUN_LIMITS.rows, references: DEFAULT_RUN_LIMITS.references });
    expect(events[0]?.detail).toMatchObject({ run: { limits: { reads: 7, steps: 3, timeMs: 5000 } } });
  });

  it('cannot be raised or lowered by a start input: a limit field is refused by the strict input', async () => {
    const store = createMemoryAgentRunStore();
    const runs = createAgentRuns({ store, runEvents: rowEvidence(store), durable: () => undefined, queue: () => undefined, resolveScope: () => Promise.resolve({ status: 'not-available' }), createDispatch: () => { throw new Error('none'); }, limits: DEFAULT_RUN_LIMITS });
    const request = { principalId: 'p', principalRole: 'investigator', previewOn: true, traceId: 't' } as unknown as StartRequest;
    const base = { request, investigationId: 'inv', descriptor: { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] }, plan: () => Promise.resolve('finished' as const) };
    for (const extra of [{ limits: { reads: 1 } }, { reads: 1 }, { timeMs: 1 }, { maxSteps: 1 }]) {
      expect(await runs.start({ ...base, ...extra } as unknown as StartInput)).toEqual({ ok: false, code: 'INVALID_PLAN' });
    }
  });
});

describe('the documentation of the run settings', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const docs = readFileSync(`${root}docs/ai-preview.md`, 'utf8');
  const example = readFileSync(`${root}.env.example`, 'utf8');

  it.each(KEYS)('names %s with its default and ceiling in the docs page and in .env.example', (key) => {
    const name = RUN_VARIABLES[key];
    expect(docs).toContain(name);
    expect(example).toContain(name);
    const line = docs.split('\n').find((text) => text.includes(name)) ?? '';
    const defaults = { reads: DEFAULT_RUN_LIMITS.reads, timeMs: DEFAULT_RUN_LIMITS.timeMs, steps: DEFAULT_RUN_LIMITS.steps, rows: DEFAULT_RUN_LIMITS.rows, references: DEFAULT_RUN_LIMITS.references, waitExpiryMs: DEFAULT_WAIT_EXPIRY_MS }[key];
    expect(line).toContain(String(defaults));
    expect(line).toContain(String(RUN_RANGES[key].max));
  });
});
