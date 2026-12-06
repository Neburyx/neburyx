import { parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HostTool } from './host-dispatch.js';
import { ELEMENT, hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;
/** A number from the source, which only a declared count field may write in the clear. */
const SOURCE_NUMBER = 918273645;
const ARGS = { top: 5, accountNumber: SOURCE_NUMBER };

type Run = HostTool['implementation']['run'];
function counted(run: Run): HostTool {
  return {
    kind: 'analysis',
    countFields: ['top'],
    implementation: {
      descriptor: { name: 'probe', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: { top: { type: 'number' }, accountNumber: { type: 'number' } }, additionalProperties: false }, outputSchema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false } },
      description: 'Probes.',
      schema: z.strictObject({ top: z.number(), accountNumber: z.number() }),
      run,
    },
  };
}

const expectCountsOnlyDeclared = (events: readonly { readonly detail?: unknown }[]): void => {
  expect(events).toHaveLength(1);
  const parameters = stepOf(events[0])?.parameters ?? [];
  expect(parameters.find((parameter) => parameter.name === 'top')).toEqual({ name: 'top', count: 5 });
  expect(parameters.find((parameter) => parameter.name === 'accountNumber')).toEqual({ name: 'accountNumber', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect(JSON.stringify(events)).not.toContain(String(SOURCE_NUMBER));
};

describe('the numbers a step event writes in the clear', () => {
  it('writes a count only for a declared count field on a step that ends normally, and hashes an undeclared number', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(counted(() => Promise.resolve({ status: 'ok', output: { count: 1 }, citations: [{ kind: 'element' as const, ref: ELEMENT }] })));
    await dispatch.dispatch({ callId: 'c-1', name: 'probe', args: ARGS }, control());
    expect(stepOf(events[0])?.outcome).toBe('ok');
    expectCountsOnlyDeclared(events);
  });

  it('keeps the same rule on a step that ends in an error', async () => {
    const { dispatch, events } = hostRig();
    dispatch.addTool(counted(() => Promise.reject(new Error('boom'))));
    await expect(dispatch.dispatch({ callId: 'c-1', name: 'probe', args: ARGS }, control())).rejects.toThrow('boom');
    expect(stepOf(events[0])).toMatchObject({ outcome: 'failed', codes: ['unexpected-error'] });
    expectCountsOnlyDeclared(events);
  });

  it('keeps the same rule on a step stopped while it ran', async () => {
    const request = new AbortController();
    const { dispatch, events } = hostRig({ signal: request.signal });
    dispatch.addTool(counted(() => (request.abort('cancel'), Promise.reject(new DOMException('aborted', 'AbortError')))));
    await expect(dispatch.dispatch({ callId: 'c-1', name: 'probe', args: ARGS }, control())).rejects.toThrow('aborted');
    expect(stepOf(events[0])).toMatchObject({ outcome: 'refused', codes: ['cancelled'] });
    expectCountsOnlyDeclared(events);
  });

  it('keeps the same rule on both branches of a product step', async () => {
    const ok = hostRig();
    await ok.dispatch.ledger.runProductStep({ tool: 'probe', kind: 'template', values: ARGS, countFields: ['top'] }, () => Promise.resolve({ value: 1, outcome: 'ok' as const, reads: 0, rows: 0 }));
    expectCountsOnlyDeclared(ok.events);
    const broken = hostRig();
    await expect(broken.dispatch.ledger.runProductStep({ tool: 'probe', kind: 'template', values: ARGS, countFields: ['top'] }, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(stepOf(broken.events[0])?.outcome).toBe('failed');
    expectCountsOnlyDeclared(broken.events);
  });

  it('hashes every number of a product step that declares no count field', async () => {
    const { dispatch, events } = hostRig();
    await dispatch.ledger.runProductStep({ tool: 'probe', kind: 'template', values: { top: 5 } }, () => Promise.resolve({ value: 1, outcome: 'ok' as const, reads: 0, rows: 0 }));
    expect(stepOf(events[0])?.parameters).toEqual([{ name: 'top', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  });
});
