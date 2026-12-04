import { SEARCH_GROUP_CAP, type AskNarrowedSearchInput, type AskNarrowedSearchRun, type AskResumeInput, type AskResumeRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { GateClient } from './gate-client.js';
import { createGateReader, type GateOperation, type GateReaderOptions } from './gate-reader.js';
import { SOURCE, never, operations, optionsOf, recordingGate } from './testing/gate-reader-support.js';

const first: AskNarrowedSearchInput = { params: { entityTypes: ['Item'], text: 'x' }, narrow: { group: 'exact', property: 'name' } };
const next = (cursor: string): AskResumeInput => ({ templateId: 'search', params: { entityTypes: ['Item'], text: 'x' }, resume: { group: 'exact', cursor }, narrow: { group: 'exact', property: 'name' } });

/** An operation that continues with the core's own cursor: the request's continuation reaches `bind`, and a page it reads is projected by the host. */
const paging = (over: Partial<GateOperation> = {}): GateOperation => ({
  descriptor: { name: 'search_paged', version: '1.0.0', parameters: { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false } },
  bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: SEARCH_GROUP_CAP },
  resumesWithCursor: true,
  bind: (_parameters, continuation) => (continuation === undefined ? { kind: 'narrowed-search', input: first } : { kind: 'resume', input: next(continuation) }),
  project: () => ({ elements: [] }),
  projectPage: (page) => ({ elements: [], retrieved: { quality: 'exact', value: 0, scope: 'page' }, scope: 'page', ...(page.kind === 'resume' ? { continuation: 'next-cursor', stop: 'page' as const } : {}) }),
  ...over,
});

function gateWith(): { gate: GateClient; log: string[]; narrowed: AskNarrowedSearchInput[]; resumed: AskResumeInput[] } {
  const { gate: base, calls } = recordingGate();
  const narrowed: AskNarrowedSearchInput[] = [];
  const resumed: AskResumeInput[] = [];
  const emptyResult = { narrowed: { group: 'exact', entityTypes: ['Item'] }, result: {} };
  const gate: GateClient = {
    ...base,
    runner: (scope) => ({
      ...(base.runner as NonNullable<GateClient['runner']>)(scope),
      searchNarrowed: async (input) => (calls.log.push('searchNarrowed'), narrowed.push(input), { status: 'ok', result: emptyResult } as unknown as AskNarrowedSearchRun),
      resume: async (input) => (calls.log.push('resume'), resumed.push(input), { status: 'ok', result: { templateId: 'search', result: {} } } as unknown as AskResumeRun),
    }),
  };
  return { gate, log: calls.log, narrowed, resumed };
}

const readerOf = (gate: GateClient, over: Partial<GateOperation> = {}, options: Partial<GateReaderOptions> = {}) => createGateReader(optionsOf(gate, { operations: [...operations(), paging(over)], ...options }));
const request = (continuation?: string) => ({ operation: 'search_paged', parameters: {}, ...(continuation === undefined ? {} : { continuation }) });

describe('an operation that continues with the core cursor', () => {
  it('reads a first page as a narrowed search, with no continuation handed to bind', async () => {
    const { gate, narrowed, resumed } = gateWith();
    const result = await readerOf(gate).read(request(), never);
    expect(narrowed).toEqual([first]);
    expect(resumed).toEqual([]);
    expect(result.status).toBe('ok');
  });

  it('hands the request continuation to bind, resumes with it, and returns the next cursor the host projected', async () => {
    const { gate, narrowed, resumed } = gateWith();
    const result = await readerOf(gate).read(request('core-cursor'), never);
    expect(narrowed).toEqual([]);
    expect(resumed).toEqual([next('core-cursor')]);
    expect(result).toMatchObject({ status: 'partial', continuation: 'next-cursor', notRead: [{ code: 'page' }] });
  });

  it('refuses a continuation that bind did not turn into a resume, and a resume with no continuation, with no gate call', async () => {
    const { gate, log } = gateWith();
    expect(await readerOf(gate, { bind: () => ({ kind: 'narrowed-search', input: first }) }).read(request('c'), never)).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(await readerOf(gate, { bind: () => ({ kind: 'resume', input: next('c') }) }).read(request(), never)).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(log).toEqual([]);
  });

  it('is not given the continuation when the operation does not resume with a cursor, and refuses it as before', async () => {
    const { gate, log } = gateWith();
    let seen: string | undefined = 'unset';
    const result = await readerOf(gate, { resumesWithCursor: false, bind: (_p, continuation) => ((seen = continuation), { kind: 'narrowed-search', input: first }) }).read(request('c'), never);
    expect(seen).toBeUndefined();
    expect(result).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(log).toEqual([]);
  });

  it('carries the label of what was not retrieved that the host projected, and unknown when it gave none', async () => {
    const { gate } = gateWith();
    const label = { quality: 'lowerBound' as const, value: 3, scope: 'not-retrieved' };
    expect(await readerOf(gate, { projectPage: () => ({ elements: [], notRetrieved: label, stop: 'page' as const }) }).read(request(), never)).toMatchObject({ coverage: { notRetrieved: label } });
    expect(await readerOf(gate).read(request(), never)).toMatchObject({ coverage: { notRetrieved: { quality: 'unknown' } } });
  });

  it('keeps the notes and the continuation the host projected for a first run, as for a page', async () => {
    const { gate } = gateWith();
    const run = paging({ bind: () => ({ kind: 'run', input: { templateId: 'expand', params: { ref: { entityType: 'Item', stableId: 'a' }, neighborTypes: ['Item'], limit: SEARCH_GROUP_CAP } } }), resumesWithCursor: false, project: () => ({ elements: [], notRead: [{ code: 'note' }], continuation: 'next' }) });
    const result = await createGateReader(optionsOf(gate, { operations: [...operations(), run] })).read({ operation: 'search_paged', parameters: {} }, never);
    expect(result).toMatchObject({ status: 'partial', continuation: 'next', notRead: [{ code: 'note' }] });
  });

  it('fails closed for a page when the operation has no page projection', async () => {
    const { gate } = gateWith();
    expect(await readerOf(gate, { projectPage: undefined }).read(request(), never)).toEqual({ status: 'failed', code: 'narrowed-search-not-projected' });
    expect(await readerOf(gate, { projectPage: undefined }).read(request('c'), never)).toEqual({ status: 'failed', code: 'resume-not-projected' });
  });
});

describe('the declared gate reads of an operation', () => {
  it('charges the extra reads before any gate call, and refuses with the code budget when the budget refuses, with no gate call', async () => {
    const { gate, log } = gateWith();
    const spent: number[] = [];
    expect((await readerOf(gate, { maxGateReads: 4 }, { spendReads: (units) => (spent.push(units), true) }).read(request(), never)).status).toBe('ok');
    expect(spent).toEqual([3]);
    log.length = 0;
    expect(await readerOf(gate, { maxGateReads: 4 }, { spendReads: () => false }).read(request(), never)).toEqual({ status: 'refused', code: 'budget' });
    expect(log).toEqual([]);
  });

  it('charges nothing extra for one declared read, and is unavailable when more are declared and nothing can charge them', async () => {
    const { gate } = gateWith();
    const spent: number[] = [];
    await readerOf(gate, {}, { spendReads: (units) => (spent.push(units), true) }).read(request(), never);
    expect(spent).toEqual([]);
    expect(await readerOf(gate, { maxGateReads: 2 }).read(request(), never)).toEqual({ status: 'refused', code: 'unavailable' });
  });

  it('refuses, when the reader is built, a declared maximum that is not a whole number from 1 to 25', () => {
    const { gate } = gateWith();
    for (const bad of [0, 1.5, 26, Number.NaN]) expect(() => readerOf(gate, { maxGateReads: bad })).toThrow();
  });
});
