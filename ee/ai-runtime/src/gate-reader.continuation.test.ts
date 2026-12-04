import type { ReadRequest } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { createGateReader, type GateReaderOptions } from './gate-reader.js';
import { heavyRun, never, operations, optionsOf, recordingGate } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };

describe('continuing a heavy run', () => {
  const continuing = { operation: 'linked', parameters: { ref }, continuation: 'token-1' };

  it('runs once with continue when the host verifies the token for this operation, version and parameters', async () => {
    const { gate, calls } = recordingGate();
    const seen: unknown[] = [];
    const verify = (...args: unknown[]): boolean => (seen.push(args), true);
    expect((await createGateReader(optionsOf(gate, { continuation: { verify } })).read(continuing, never)).status).toBe('ok');
    expect(calls.runs.map((run) => run.continuing)).toEqual([true]);
    expect(seen).toEqual([['token-1', 'linked', '1.0.0', { ref, limit: 25 }]]);
  });

  const refusedCases: [string, Partial<GateReaderOptions>, ReadRequest][] = [
    ['a token the host does not verify', { continuation: { verify: () => false } }, continuing],
    ['no verifier at all', {}, continuing],
    ['an operation that cannot resume, whatever the host verifies', { continuation: { verify: () => true } }, { operation: 'entity', parameters: { ref }, continuation: 'token-1' }],
    ['a paged template the runner does not continue', { continuation: { verify: () => true } }, { operation: 'expand', parameters: { ref }, continuation: 'token-1' }],
    ['an operation declared resumable whose bound read is not a heavy-capable template', { continuation: { verify: () => true }, operations: operations({ linked: { bind: () => ({ kind: 'run' as const, input: { templateId: 'expand' as const, params: { limit: 25 } as never } }) } }) }, continuing],
    ['a file query, which the runner never continues', { continuation: { verify: () => true } }, { operation: 'by_name', parameters: { name: 'a' }, continuation: 'token-1' }],
  ];

  it.each(refusedCases)('refuses %s with no call', async (_name, options, request) => {
    const { gate, calls } = recordingGate();
    expect(await createGateReader(optionsOf(gate, options)).read(request, never)).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(calls.log).toEqual([]);
  });

  it('never sets continue without a token, so a heavy run stops at the answer', async () => {
    const { gate, calls } = recordingGate({ run: () => heavyRun });
    const result = await createGateReader(optionsOf(gate, { continuation: { verify: () => true } })).read({ operation: 'linked', parameters: { ref } }, never);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'heavy', count: { quality: 'lowerBound' } }, { code: 'continue-limit' }] });
    expect(calls.runs.map((run) => run.continuing)).toEqual([false]);
  });

});
