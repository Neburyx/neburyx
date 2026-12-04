import type { AskResumeInput, AskResumeRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { GateClient } from './gate-client.js';
import { RESUME_NOT_PROJECTED, createGateReader, type GateOperation } from './gate-reader.js';
import { SOURCE, never, operations, optionsOf, recordingGate } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };
const resumed: AskResumeInput = { templateId: 'expand', params: { ref: { sourceId: SOURCE, ...ref }, neighborTypes: ['Item'], direction: 'both', limit: 10 } as never, resume: { cursor: 'cursor-1' } };

/** An operation of the library whose host binds the resume of a cursor; the request never carries the cursor itself. */
const resuming = (over: Partial<GateOperation> = {}): GateOperation => ({
  descriptor: { name: 'expand_more', version: '1.0.0', parameters: { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false } },
  bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: 25 },
  bind: () => ({ kind: 'resume', input: resumed }),
  project: () => ({ elements: [] }),
  ...over,
});

function resumingGate(answer: AskResumeRun | (() => Promise<AskResumeRun>), omitResume = false): { gate: GateClient; seen: { scope: unknown; input: AskResumeInput }[]; log: string[] } {
  const { gate: base, calls } = recordingGate();
  const seen: { scope: unknown; input: AskResumeInput }[] = [];
  const gate: GateClient = {
    ...base,
    runner: (scope) => ({
      ...(base.runner as NonNullable<GateClient['runner']>)(scope),
      ...(omitResume ? {} : { resume: async (input) => (seen.push({ scope, input }), typeof answer === 'function' ? answer() : answer) }),
    }),
  };
  return { gate, seen, log: calls.log };
}

const readOf = (gate: GateClient, over: Partial<GateOperation> = {}) => createGateReader(optionsOf(gate, { operations: [...operations(), resuming(over)] })).read({ operation: 'expand_more', parameters: {} }, never);

describe('resuming a verified cursor through the gate reader', () => {
  it('hands the input the host bound to the runner unchanged, for the bound source and mask, and nothing else', async () => {
    const { gate, seen } = resumingGate({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } as never });
    await readOf(gate);
    expect(seen).toEqual([{ scope: { sourceId: SOURCE, mask: false }, input: resumed }]);
  });

  it('refuses a request that tries to supply a cursor, with no call', async () => {
    const { gate, seen } = resumingGate({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } as never });
    const reader = createGateReader(optionsOf(gate, { operations: [...operations(), resuming()] }));
    const result = await reader.read({ operation: 'expand_more', parameters: { cursor: 'c' } }, never);
    expect(result.status).toBe('refused');
    expect(seen).toEqual([]);
  });

  it('maps a refusal of the gate as any run refusal is mapped', async () => {
    const { gate } = resumingGate({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } as never });
    const result = await readOf(gate);
    expect(result.status).toBe('refused');
  });

  it('fails closed with a fixed code when a page was read, since a resumed page has no projection yet, and hands back nothing of it', async () => {
    const page = { status: 'ok', result: { templateId: 'expand', result: { anchor: ref, nodes: [{ secret: 'x' }], pages: [] } } } as unknown as AskResumeRun;
    const { gate } = resumingGate(page);
    expect(await readOf(gate, { project: () => { throw new Error('a resumed page must not reach the projection'); } })).toEqual({ status: 'failed', code: RESUME_NOT_PROJECTED });
  });

  it('is refused as unavailable, with no source call, when the edition gives no resume member', async () => {
    const { gate, seen, log } = resumingGate({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } as never }, true);
    expect(await readOf(gate)).toEqual({ status: 'refused', code: 'unavailable' });
    expect(seen).toEqual([]);
    expect(log).toEqual(['sourceReadable']);
  });

  it('is refused for an operation whose bound is not a page limit, and is never a continuation', async () => {
    const { gate, seen } = resumingGate({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } as never });
    expect(await readOf(gate, { bound: { kind: 'single' } })).toEqual({ status: 'refused', code: 'bound-mismatch' });
    const reader = createGateReader(optionsOf(gate, { operations: [...operations(), resuming({ resumable: true })], continuation: { verify: () => true } }));
    expect(await reader.read({ operation: 'expand_more', parameters: {}, continuation: 'token' }, never)).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(seen).toEqual([]);
  });

  it('makes no call after the signal aborts', async () => {
    const { gate, seen } = resumingGate({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } as never });
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(createGateReader(optionsOf(gate, { operations: [...operations(), resuming()] })).read({ operation: 'expand_more', parameters: {} }, controller.signal)).rejects.toThrow('stop');
    expect(seen).toEqual([]);
  });
});
