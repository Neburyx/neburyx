import { SEARCH_GROUP_CAP, type AskNarrowedSearchInput, type AskNarrowedSearchRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { GateClient } from './gate-client.js';
import { NARROWED_SEARCH_NOT_PROJECTED, createGateReader, type GateOperation } from './gate-reader.js';
import { SOURCE, never, operations, optionsOf, recordingGate } from './testing/gate-reader-support.js';

const narrowedInput: AskNarrowedSearchInput = { params: { entityTypes: ['Item'], text: 'x' }, narrow: { group: 'exact', property: 'name' } };

/** An operation whose host binds a narrowed search; the request carries no narrowing of its own. */
const narrowing = (over: Partial<GateOperation> = {}): GateOperation => ({
  descriptor: { name: 'search_narrowed', version: '1.0.0', parameters: { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false } },
  bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: SEARCH_GROUP_CAP },
  bind: () => ({ kind: 'narrowed-search', input: narrowedInput }),
  project: () => {
    throw new Error('a narrowed search must not reach the projection');
  },
  ...over,
});

function gateWith(answer: AskNarrowedSearchRun | (() => Promise<AskNarrowedSearchRun>), omit = false): { gate: GateClient; seen: { scope: unknown; input: AskNarrowedSearchInput }[]; log: string[] } {
  const { gate: base, calls } = recordingGate();
  const seen: { scope: unknown; input: AskNarrowedSearchInput }[] = [];
  const gate: GateClient = {
    ...base,
    runner: (scope) => ({
      ...(base.runner as NonNullable<GateClient['runner']>)(scope),
      ...(omit ? {} : { searchNarrowed: async (input) => (seen.push({ scope, input }), typeof answer === 'function' ? answer() : answer) }),
    }),
  };
  return { gate, seen, log: calls.log };
}

const refusedAnswer: AskNarrowedSearchRun = { status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } };
const readOf = (gate: GateClient, over: Partial<GateOperation> = {}, parameters: Record<string, unknown> = {}) => createGateReader(optionsOf(gate, { operations: [...operations(), narrowing(over)] })).read({ operation: 'search_narrowed', parameters }, never);

describe('a narrowed search through the gate reader', () => {
  it('hands the input the host bound to the runner unchanged, for the bound source and mask', async () => {
    const { gate, seen } = gateWith(refusedAnswer);
    await readOf(gate);
    expect(seen).toEqual([{ scope: { sourceId: SOURCE, mask: false }, input: narrowedInput }]);
  });

  it('refuses a request that supplies a narrowing of its own, with no call', async () => {
    const { gate, seen } = gateWith(refusedAnswer);
    expect((await readOf(gate, {}, { property: 'name' })).status).toBe('refused');
    expect(seen).toEqual([]);
  });

  it('maps a refusal of the gate as any run refusal is mapped', async () => {
    const { gate } = gateWith({ status: 'refused', refusal: { code: 'NOT_FOUND' } });
    expect((await readOf(gate)).status).toBe('refused');
  });

  it('fails closed with a fixed code when an answer was read, since it has no projection yet, and hands back nothing of it', async () => {
    const answer = { status: 'ok', result: { narrowed: { group: 'exact', entityTypes: [] }, result: { secret: 'x' } } } as unknown as AskNarrowedSearchRun;
    const { gate } = gateWith(answer);
    expect(await readOf(gate)).toEqual({ status: 'failed', code: NARROWED_SEARCH_NOT_PROJECTED });
  });

  it('is refused as unavailable, with no source call, when the edition gives no narrowed search', async () => {
    const { gate, seen, log } = gateWith(refusedAnswer, true);
    expect(await readOf(gate)).toEqual({ status: 'refused', code: 'unavailable' });
    expect(seen).toEqual([]);
    expect(log).toEqual(['sourceReadable']);
  });

  it('is refused under a bound that is not a page limit, under a limit below the group cap, and as a continuation, and taken at the cap', async () => {
    const { gate, seen } = gateWith(refusedAnswer);
    expect(await readOf(gate, { bound: { kind: 'single' } })).toEqual({ status: 'refused', code: 'bound-mismatch' });
    expect(await readOf(gate, { bound: { kind: 'refs', max: 3 } })).toEqual({ status: 'refused', code: 'bound-mismatch' });
    expect(await readOf(gate, { bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: SEARCH_GROUP_CAP - 1 } })).toEqual({ status: 'refused', code: 'over-bound' });
    const reader = createGateReader(optionsOf(gate, { operations: [...operations(), narrowing({ resumable: true })], continuation: { verify: () => true } }));
    expect(await reader.read({ operation: 'search_narrowed', parameters: {}, continuation: 'token' }, never)).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(seen).toEqual([]);
    await readOf(gate);
    expect(seen).toHaveLength(1);
  });

  it('makes no call after the signal aborts, and stops waiting for one in flight', async () => {
    const { gate, seen } = gateWith(refusedAnswer);
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(createGateReader(optionsOf(gate, { operations: [...operations(), narrowing()] })).read({ operation: 'search_narrowed', parameters: {} }, controller.signal)).rejects.toThrow('stop');
    expect(seen).toEqual([]);
    let finish: (run: AskNarrowedSearchRun) => void = () => undefined;
    const pending = gateWith(() => new Promise<AskNarrowedSearchRun>((resolve) => (finish = resolve)));
    const inFlight = new AbortController();
    const reading = createGateReader(optionsOf(pending.gate, { operations: [...operations(), narrowing()] })).read({ operation: 'search_narrowed', parameters: {} }, inFlight.signal);
    const rejected = expect(reading).rejects.toThrow('later');
    await new Promise((resolve) => setImmediate(resolve));
    inFlight.abort(new Error('later'));
    finish(refusedAnswer);
    await rejected;
  });
});
