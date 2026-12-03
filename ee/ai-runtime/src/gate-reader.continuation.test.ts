import type { AskRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createGateReader } from './gate-reader.js';
import { never, operations, optionsOf, recordingGate } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };
const heavy: AskRun = { status: 'ok', result: { templateId: 'linked-entities', result: { status: 'heavy' } } as never };

describe('continuing a heavy run', () => {
  const continuing = { operation: 'expand', parameters: { ref }, continuation: 'token-1' };

  it('runs once with continue when the host verifies the token for this operation, version and parameters', async () => {
    const { gate, calls } = recordingGate();
    const seen: unknown[] = [];
    const verify = (...args: unknown[]) => (seen.push(args), true);
    expect((await createGateReader(optionsOf(gate, { continuation: { verify } })).read(continuing, never)).status).toBe('ok');
    expect(calls.runs.map((run) => run.continuing)).toEqual([true]);
    expect(seen).toEqual([['token-1', 'expand', '1.0.0', { ref }]]);
  });

  it.each([
    ['a token the host does not verify', { continuation: { verify: () => false } }, continuing],
    ['no verifier at all', {}, continuing],
    ['an operation that cannot resume', { continuation: { verify: () => true } }, { operation: 'entity', parameters: { ref }, continuation: 'token-1' }],
    ['a file query, which the runner never continues', { continuation: { verify: () => true } }, { operation: 'by_name', parameters: { name: 'a' }, continuation: 'token-1' }],
  ])('refuses %s with no call', async (_name, options, request) => {
    const { gate, calls } = recordingGate();
    expect(await createGateReader(optionsOf(gate, options)).read(request, never)).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(calls.log).toEqual([]);
  });

  it('never sets continue without a token, so a heavy run stops at the answer', async () => {
    const { gate, calls } = recordingGate({ run: () => heavy });
    const result = await createGateReader(optionsOf(gate, { continuation: { verify: () => true } })).read({ operation: 'expand', parameters: { ref } }, never);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'heavy' }] });
    expect(calls.runs.map((run) => run.continuing)).toEqual([false]);
  });

  it('marks only the heavy-capable operations as resumable in the synthetic set', () => {
    expect(operations().filter((operation) => operation.resumable === true).map((operation) => operation.descriptor.name)).toEqual(['expand']);
  });
});
