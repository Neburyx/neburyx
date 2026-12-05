import { SEARCH_GROUP_CAP, type AskNarrowedSearchInput, type AskResumeInput } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { GateClient } from './gate-client.js';
import { createGateReader, type GateOperation } from './gate-reader.js';
import { never, operations, optionsOf, recordingGate } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };
const resumed: AskResumeInput = { templateId: 'expand', params: { ref, neighborTypes: ['Item'], direction: 'both', limit: 10 }, resume: { cursor: 'cursor-1' } };
const narrowed: AskNarrowedSearchInput = { params: { entityTypes: ['Item'], text: 'x' }, narrow: { group: 'exact', property: 'name' } };
const parametersOf = { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false } as const;

const resuming: GateOperation = { descriptor: { name: 'expand_more', version: '1.0.0', parameters: parametersOf }, bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: 25 }, bind: () => ({ kind: 'resume', input: resumed }), project: () => ({ elements: [] }) };
const narrowing: GateOperation = { descriptor: { name: 'search_narrowed', version: '1.0.0', parameters: parametersOf }, bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: SEARCH_GROUP_CAP }, bind: () => ({ kind: 'narrowed-search', input: narrowed }), project: () => ({ elements: [] }) };

const REQUESTS = {
  run: { operation: 'expand', parameters: { ref } },
  resume: { operation: 'expand_more', parameters: {} },
  'narrowed search': { operation: 'search_narrowed', parameters: {} },
} as const;

/** A gate client whose runner records the options of each call, in the order the calls were made, and answers a refusal after the script's wait. */
function optionRecordingGate(wait: () => Promise<void> = () => Promise.resolve()) {
  const { gate: base } = recordingGate();
  const seen: { readonly method: string; readonly options: unknown }[] = [];
  const refused = { status: 'refused' as const, refusal: { code: 'ASK_INTENT_INVALID' as const } };
  const gate: GateClient = {
    ...base,
    runner: () => ({
      run: async (_input, options) => (seen.push({ method: 'run', options }), await wait(), refused),
      resume: async (_input, options) => (seen.push({ method: 'resume', options }), await wait(), refused),
      searchNarrowed: async (_input, options) => (seen.push({ method: 'searchNarrowed', options }), await wait(), refused),
    }),
  };
  return { gate, seen };
}

const readerOf = (gate: GateClient) => createGateReader(optionsOf(gate, { operations: [...operations(), resuming, narrowing] }));
const hold = () => {
  let release: () => void = () => undefined;
  const pending = new Promise<void>((resolve) => (release = resolve));
  return { pending, release };
};

describe.each(Object.entries(REQUESTS))('a %s with no deadline', (_name, request) => {
  it('passes the read\'s own signal to the runner as `signal` and nothing else', async () => {
    const { gate, seen } = optionRecordingGate();
    const controller = new AbortController();
    await readerOf(gate).read(request, controller.signal);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.options).toEqual({ signal: controller.signal });
    expect(Object.keys(seen[0]?.options as object)).toEqual(['signal']);
  });
});

describe.each(Object.entries(REQUESTS))('a %s with a deadline', (_name, request) => {
  it('passes the combined signal in the call options and no separate deadline, and the read stops when the deadline passes', async () => {
    const waiting = hold();
    const { gate, seen } = optionRecordingGate(() => waiting.pending);
    const controller = new AbortController();
    const reading = readerOf(gate).read({ ...request, limits: { deadlineMs: 20 } }, controller.signal);
    const outcome = reading.then(() => 'answered', () => 'rejected');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const options = seen[0]?.options as { signal: AbortSignal; deadlineMs?: number };
    expect(Object.keys(options)).toEqual(['signal']);
    expect(options.signal).not.toBe(controller.signal);
    expect(options.signal.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(options.signal.aborted).toBe(true);
    expect(await outcome).toBe('rejected');
    waiting.release();
  });

  it('stops the read on the call\'s signal when the caller aborts, rejects with the signal\'s reason, and makes no later call', async () => {
    const waiting = hold();
    const { gate, seen } = optionRecordingGate(() => waiting.pending);
    const controller = new AbortController();
    const reading = readerOf(gate).read({ ...request, limits: { deadlineMs: 60_000 } }, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort(new Error('stop'));
    await expect(reading).rejects.toThrow('stop');
    expect((seen[0]?.options as { signal: AbortSignal }).signal.aborted).toBe(true);
    waiting.release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(seen).toHaveLength(1);
  });
});

describe('a deadline that ended a run', () => {
  it('rejects as an abort does, and a late result is neither handed back nor used', async () => {
    const waiting = hold();
    let projected = 0;
    const { gate } = optionRecordingGate(() => waiting.pending);
    const base = optionsOf(gate, { operations: operations() });
    const wrapped = base.operations.map((operation) => (operation.descriptor.name === 'expand' ? { ...operation, project: (answer: never) => (projected++, operation.project(answer)) } : operation));
    const reading = createGateReader({ ...base, operations: wrapped }).read({ ...REQUESTS.run, limits: { deadlineMs: 10 } }, never);
    const outcome = reading.then(() => 'answered', () => 'rejected');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await outcome).toBe('rejected');
    waiting.release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(projected).toBe(0);
  });
});

describe('a continuing run', () => {
  it('passes `continue` as before, with the read\'s signal beside it and nothing else', async () => {
    const { gate, seen } = optionRecordingGate();
    const controller = new AbortController();
    const reader = createGateReader(optionsOf(gate, { continuation: { verify: () => true } }));
    await reader.read({ operation: 'linked', parameters: { ref }, continuation: 'token-1' }, controller.signal);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.options).toEqual({ signal: controller.signal, continue: true });
    expect(Object.keys(seen[0]?.options as object).sort()).toEqual(['continue', 'signal']);
  });
});

describe('a read that does not use the runner', () => {
  it('is unchanged: an element read gets the signal as before', async () => {
    const { gate, calls } = recordingGate();
    const controller = new AbortController();
    await createGateReader(optionsOf(gate)).read({ operation: 'elements', parameters: { ids: ['a'] } }, controller.signal);
    expect(calls.elements).toHaveLength(1);
    expect(calls.elements[0]?.scope).toMatchObject({ signal: controller.signal });
  });
});
