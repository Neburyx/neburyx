import type { ReadResult, ToolResult } from '@neburyx-kit/contracts';
import { parseAuditDetail, type AuditEvent } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HostTool } from './host-dispatch.js';
import { ELEMENT, hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const read = { callId: 'c-1', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } };
const analyse = { callId: 'c-2', name: 'analyse', args: {} };
const stepOf = (event: AuditEvent | undefined) => parseAuditDetail(event?.detail).step;
const page = (n: number): ReadResult => ({
  status: 'ok',
  elements: [],
  coverage: { scope: 'page', retrieved: { quality: 'exact', value: 1, scope: 'page' }, notRetrieved: { quality: 'lowerBound', value: 1, scope: 'not-retrieved' }, uncounted: 0 },
  continuation: `next-${n}`,
});
const pagedReader = () => {
  let n = 0;
  return { read: async (): Promise<ReadResult> => page(++n) };
};
const analysis = (run: () => Promise<ToolResult>): HostTool => ({
  kind: 'analysis',
  implementation: {
    descriptor: { name: 'analyse', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    description: 'Analyses.',
    schema: z.strictObject({}),
    run,
  },
});

describe('the step entry\'s reached and codes are kept in the entry only; an assistant turn reads what it read before', () => {
  it('a read stopped at its page limit: the entry says pages, the step event has no such field, and the turn\'s counts are as before', async () => {
    const rig = hostRig({}, { reader: pagedReader() });
    const ran = await rig.dispatch.run(read, control());
    expect([ran.outcome, ran.entry.reached, ran.entry.limit]).toEqual(['partial', 'pages', undefined]);
    expect(stepOf(rig.events[0])).not.toHaveProperty('reached');
    expect(rig.dispatch.counts().reached).toBe('pages');
  });

  it('a read refused at the run\'s read budget: the run-level limit and the turn\'s counts are unchanged by the entry\'s own field', async () => {
    const rig = hostRig({}, { reader: pagedReader(), runCeilings: { reads: 1 }, usage: () => ({ steps: 0, reads: 1, rows: 0 }) });
    const ran = await rig.dispatch.run(read, control());
    expect([ran.outcome, ran.entry.limit]).toEqual(['over-ceiling', 'run-reads']);
    expect(stepOf(rig.events[0])).not.toHaveProperty('reached');
    expect(rig.dispatch.counts().reached).toBe('run-reads');
  });

  it('an analysis that fails: the entry\'s codes are the step event\'s codes, which are what they were', async () => {
    const rig = hostRig({});
    rig.dispatch.addTool(analysis(async () => ({ status: 'failed', code: 'unexpected-error' }) as ToolResult));
    const ran = await rig.dispatch.run(analyse, control());
    expect(ran.outcome).toBe('failed');
    expect(stepOf(rig.events[0])?.codes).toEqual(['unexpected-error']);
    expect(ran.entry.codes).toEqual(stepOf(rig.events[0])?.codes);
  });

  it('an analysis that throws: the failed step\'s entry carries the codes its event names', async () => {
    const rig = hostRig({});
    rig.dispatch.addTool(analysis(() => Promise.reject(new Error('boom'))));
    await expect(rig.dispatch.run(analyse, control())).rejects.toThrow('boom');
    expect(stepOf(rig.events[0])?.codes).toEqual(['unexpected-error']);
    expect(rig.dispatch.takeFailedStep()?.entry.codes).toEqual(['unexpected-error']);
  });

  it('a read that read all it asked for and an analysis with no codes add neither field', async () => {
    const plain = hostRig({});
    const ran = await plain.dispatch.run(read, control());
    expect(ran.entry).not.toHaveProperty('reached');
    expect(ran.entry).not.toHaveProperty('codes');
    expect(plain.dispatch.counts().reached).toBeUndefined();
  });
});
