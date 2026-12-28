import { parseReadResult } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { createGateReader } from './gate-reader.js';
import { never, operationNamed, optionsOf, recordingGate, SOURCE } from './testing/gate-reader-support.js';

const entity = { operation: 'entity', parameters: { ref: { entityType: 'Item', stableId: 'a-1' } } };

describe('one registered read through the gate', () => {
  it('runs a template once, as the bound source and mask, and answers a result the library accepts', async () => {
    const { gate, calls } = recordingGate();
    const result = await createGateReader(optionsOf(gate, { binding: { sourceId: SOURCE, mask: true } })).read(entity, never);
    expect(result.status).toBe('ok');
    expect(parseReadResult(result).ok).toBe(true);
    expect(calls.runs).toEqual([{ scope: { sourceId: SOURCE, mask: true }, input: { templateId: 'entity', params: entity.parameters }, continuing: false }]);
  });

  it('refuses an operation that is not registered and calls nothing', async () => {
    const { gate, calls } = recordingGate();
    expect(await createGateReader(optionsOf(gate)).read({ operation: 'delete_all', parameters: {} }, never)).toEqual({ status: 'refused', code: 'unregistered-operation' });
    expect(calls.log).toEqual([]);
  });
});

describe('binding to the turn', () => {
  const asked = { operation: 'entity', parameters: { ref: { entityType: 'Item', stableId: 'a-1' } } };

  it('asks whether the caller may read the source before every read, and nothing is cached', async () => {
    const { gate, calls } = recordingGate();
    const reader = createGateReader(optionsOf(gate));
    await reader.read(asked, never);
    await reader.read(asked, never);
    expect(calls.log).toEqual(['sourceReadable', 'run', 'sourceReadable', 'run']);
  });

  it('asks about the investigation too when one is bound, before the runner, and refuses a stale one with no read', async () => {
    const stale = Object.assign(new Error('x'), { code: 'CONFLICT' });
    const { gate, calls } = recordingGate({ investigationReadable: () => Promise.reject(stale) });
    const result = await createGateReader(optionsOf(gate, { binding: { sourceId: SOURCE, investigationId: 'inv-1', mask: false } })).read(asked, never);
    expect(result).toEqual({ status: 'refused', code: 'conflict' });
    expect(calls.log).toEqual(['sourceReadable', 'investigationReadable']);
  });

  it('answers a source the caller may not read as not-found, with no read', async () => {
    const { gate, calls } = recordingGate({ sourceReadable: () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' })) });
    expect(await createGateReader(optionsOf(gate)).read(asked, never)).toEqual({ status: 'refused', code: 'not-found' });
    expect(calls.runs).toEqual([]);
  });

  it.each([
    ['when the source is asked about', { sourceReadable: () => Promise.reject(Object.assign(new Error('x'), { rulesFailure: 'unread' })) }],
    ['when the investigation is asked about', { investigationReadable: () => Promise.reject(Object.assign(new Error('x'), { rulesFailure: 'unrecorded' })) }],
  ])('throws a failure of the type rules %s, so it is never a read that failed', async (_name, script) => {
    const { gate, calls } = recordingGate(script);
    const reader = createGateReader(optionsOf(gate, { binding: { sourceId: SOURCE, investigationId: 'inv-1', mask: false } }));
    await expect(reader.read(asked, never)).rejects.toHaveProperty('rulesFailure');
    expect(calls.runs).toEqual([]);
  });

  it.each([
    ['mask', { mask: false }],
    ['investigationId', { investigationId: 'inv-2' }],
  ])('refuses a parameter %s: the binding is the host', async (_name, extra) => {
    const { gate, calls } = recordingGate();
    const reader = createGateReader(optionsOf(gate));
    expect((await reader.read({ operation: 'entity', parameters: { ref: { entityType: 'Item', stableId: 'a-1' }, ...extra } }, never)).status).toBe('refused');
    expect(calls.log).toEqual([]);
  });

  it('refuses a reference of another source at any depth, and accepts one of the bound source', async () => {
    const { gate, calls } = recordingGate();
    const reader = createGateReader(optionsOf(gate, { operations: [] }));
    expect(reader).toBeDefined();
    const loose = createGateReader(optionsOf(gate, { operations: [{ ...operationNamed('entity'), descriptor: { name: 'entity', version: '1.0.0', parameters: { type: 'object', properties: { ref: { type: 'object', properties: { sourceId: { type: 'string' }, entityType: { type: 'string' }, stableId: { type: 'string' } }, required: ['sourceId', 'entityType', 'stableId'], additionalProperties: false } }, required: ['ref'], additionalProperties: false } } }] }));
    const other = await loose.read({ operation: 'entity', parameters: { ref: { sourceId: 'src-2', entityType: 'Item', stableId: 'a-1' } } }, never);
    expect(other).toEqual({ status: 'refused', code: 'scope-override' });
    expect(calls.log).toEqual([]);
    expect((await loose.read({ operation: 'entity', parameters: { ref: { sourceId: SOURCE, entityType: 'Item', stableId: 'a-1' } } }, never)).status).toBe('ok');
  });

  it('runs an intent of the operator folder with the host-selected intent and string values only', async () => {
    const { gate, calls } = recordingGate();
    const reader = createGateReader(optionsOf(gate));
    expect((await reader.read({ operation: 'by_name', parameters: { name: 'Acme' } }, never)).status).toBe('ok');
    expect(calls.runs[0]?.input).toEqual({ fileQuery: { intent: 'by-name', values: { name: 'Acme' } } });
    expect((await reader.read({ operation: 'by_name', parameters: { name: 7 } }, never)).status).toBe('refused');
    expect(calls.runs).toHaveLength(1);
  });

  it('reads elements with the bound investigation, source, mask and signal; with none bound, the source read; neither falls back', async () => {
    const bound = recordingGate();
    await createGateReader(optionsOf(bound.gate, { binding: { sourceId: SOURCE, investigationId: 'inv-1', mask: true } })).read({ operation: 'elements', parameters: { ids: ['a'] } }, never);
    expect(bound.calls.log).toEqual(['sourceReadable', 'investigationReadable', 'readElements']);
    expect(bound.calls.elements[0]?.scope).toMatchObject({ investigationId: 'inv-1', sourceId: SOURCE, mask: true });
    const free = recordingGate();
    await createGateReader(optionsOf(free.gate)).read({ operation: 'elements', parameters: { ids: ['a'] } }, never);
    expect(free.calls.log).toEqual(['sourceReadable', 'readSourceElements']);
    const missing = recordingGate({ omit: ['readElements'] });
    const result = await createGateReader(optionsOf(missing.gate, { binding: { sourceId: SOURCE, investigationId: 'inv-1', mask: false } })).read({ operation: 'elements', parameters: { ids: ['a'] } }, never);
    expect(result).toEqual({ status: 'refused', code: 'unavailable' });
    expect(missing.calls.log).toEqual([]);
  });

  it('fails closed when the gate client lacks the readable check, with no run', async () => {
    const { gate, calls } = recordingGate({ omit: ['sourceReadable'] });
    expect(await createGateReader(optionsOf(gate)).read(asked, never)).toEqual({ status: 'refused', code: 'unavailable' });
    expect(calls.log).toEqual([]);
  });

});
