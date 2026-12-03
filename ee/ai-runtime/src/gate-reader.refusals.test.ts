import { MAX_READ_REFS } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createGateReader, GateReaderError, type OperationBound } from './gate-reader.js';
import { never, operationNamed, operations, optionsOf, recordingGate } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };
const reader = () => {
  const { gate, calls } = recordingGate();
  return { reader: createGateReader(optionsOf(gate)), calls };
};

describe('a request refused before the gate', () => {
  it.each([
    ['a malformed request', { operation: 'entity', parameters: 'x' }, 'invalid-request'],
    ['an unknown operation', { operation: 'drop_everything', parameters: {} }, 'unregistered-operation'],
    ['an unknown version', { operation: 'entity', version: '9.0.0', parameters: { ref } }, 'unregistered-operation'],
    ['a missing parameter', { operation: 'entity', parameters: {} }, 'invalid-parameters'],
    ['an extra parameter', { operation: 'entity', parameters: { ref, extra: 1 } }, 'invalid-parameters'],
    ['a wrong type', { operation: 'entity', parameters: { ref: 'a-1' } }, 'invalid-parameters'],
    ['a number given as a string', { operation: 'expand', parameters: { ref, limit: '10' } }, 'invalid-parameters'],
  ])('%s: a code only, and no call', async (_name, request, code) => {
    const { reader: gate, calls } = reader();
    expect(await gate.read(request as never, never)).toEqual({ status: 'refused', code });
    expect(calls.log).toEqual([]);
  });

  it.each([['query'], ['cypher'], ['statement']])('refuses a raw-query field %s at the request and inside parameters, and no call', async (field) => {
    const { reader: gate, calls } = reader();
    expect((await gate.read({ operation: 'entity', parameters: { ref }, [field]: 'MATCH (n) RETURN n' }, never)).status).toBe('refused');
    expect(await gate.read({ operation: 'entity', parameters: { ref: { ...ref, [field]: 'MATCH (n) RETURN n' } } }, never)).toMatchObject({ status: 'refused' });
    expect(calls.log).toEqual([]);
  });

  it('reads a search string as a value, not as syntax', async () => {
    const { reader: gate, calls } = reader();
    expect((await gate.read({ operation: 'search', parameters: { value: 'MATCH (n) DETACH DELETE n' } }, never)).status).toBe('ok');
    expect(calls.runs[0]?.input).toEqual({ templateId: 'search', params: { entityTypes: ['Item'], text: 'MATCH (n) DETACH DELETE n' } });
  });

  it('refuses a registered operation that is open or has no sound bound, and one named for a query', () => {
    const { gate } = recordingGate();
    const first = operationNamed('entity');
    const build = (over: object) => () => createGateReader(optionsOf(gate, { operations: [{ ...first, ...over } as never] }));
    expect(build({ descriptor: { ...first.descriptor, parameters: { type: 'object', properties: {} } } })).toThrow(GateReaderError);
    expect(build({ descriptor: { ...first.descriptor, parameters: { type: 'object', properties: { cypher: { type: 'string' } }, additionalProperties: false } } })).toThrow(/raw-query-name/);
    for (const bound of [{ kind: 'page-limit', parameter: 'limit', max: 10, fallback: 20 }, { kind: 'refs', max: 0 }, { kind: 'refs', max: MAX_READ_REFS + 1 }, { kind: 'file-query', maxPage: 1.5 }, { kind: 'none' }] as unknown as OperationBound[]) expect(build({ bound })).toThrow(/invalid-bound/);
  });
});

describe('a schema or a read that does not match its declared bound', () => {
  const { gate } = recordingGate();
  const entity = operationNamed('entity');
  const withParameters = (parameters: Record<string, unknown>) => () => createGateReader(optionsOf(gate, { operations: [{ ...entity, descriptor: { ...entity.descriptor, parameters } }] }));

  it.each([
    ['an open object nested in a property', { type: 'object', properties: { ref: { type: 'object', properties: {} } }, additionalProperties: false }],
    ['an open object in array items', { type: 'object', properties: { list: { type: 'array', items: { type: 'object', properties: {} } } }, additionalProperties: false }],
    ['an open object in a combinator', { type: 'object', properties: { x: { anyOf: [{ type: 'object', properties: {} }, { type: 'string' }] } }, additionalProperties: false }],
    ['an open object in a definition', { type: 'object', properties: {}, additionalProperties: false, $defs: { loose: { type: 'object' } } }],
  ])('refuses to register %s', (_name, parameters) => {
    expect(withParameters(parameters)).toThrow(/open-parameters/);
  });

  it('refuses a request whose limit and page size disagree, and applies the smaller bound to references', async () => {
    const { gate: client, calls } = recordingGate();
    const reader = createGateReader(optionsOf(client));
    expect(await reader.read({ operation: 'expand', parameters: { ref, limit: 20 }, limits: { pageSize: 5 } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(await reader.read({ operation: 'elements', parameters: { ids: ['a', 'b'] }, limits: { pageSize: 1 } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(calls.log).toEqual([]);
    expect((await reader.read({ operation: 'expand', parameters: { ref, limit: 5 }, limits: { pageSize: 5 } }, never)).status).toBe('ok');
  });

  it('refuses a read whose bound runner input carries a larger limit than the one checked, and one that is not a whole number, with no call', async () => {
    const { gate: client, calls } = recordingGate();
    const widen = (limit: unknown) => ({ bind: (p: Readonly<Record<string, unknown>>) => ({ kind: 'run' as const, input: { templateId: 'expand' as const, params: { ...p, limit } as never } }) });
    for (const limit of [99, 0, 1.5, '5']) {
      const reader = createGateReader(optionsOf(client, { operations: operations({ expand: widen(limit) }) }));
      expect(await reader.read({ operation: 'expand', parameters: { ref }, limits: { pageSize: 5 } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    }
    expect(calls.log).toEqual([]);
    const within = createGateReader(optionsOf(client, { operations: operations({ expand: widen(3) }) }));
    expect((await within.read({ operation: 'expand', parameters: { ref }, limits: { pageSize: 5 } }, never)).status).toBe('ok');
  });

  it('refuses a read whose bound input drops the limit, even for an operation that would be fixed, and a search read at a cap above the checked limit, with no call', async () => {
    const { gate: client, calls } = recordingGate();
    const dropped = { bind: (p: Readonly<Record<string, unknown>>) => ({ kind: 'run' as const, input: { templateId: 'expand' as const, params: { ref: p.ref } as never } }) };
    expect(await createGateReader(optionsOf(client, { operations: operations({ expand: dropped }) })).read({ operation: 'expand', parameters: { ref }, limits: { pageSize: 1 } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(await createGateReader(optionsOf(client)).read({ operation: 'search', parameters: { value: 'a', limit: 10 } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(await createGateReader(optionsOf(client, { operations: operations({ expand: { ...dropped, bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: 25 } } }) })).read({ operation: 'expand', parameters: { ref }, limits: { pageSize: 30 } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(calls.log).toEqual([]);
    expect((await createGateReader(optionsOf(client)).read({ operation: 'search', parameters: { value: 'a' } }, never)).status).toBe('ok');
  });

  it('refuses a read whose kind is not the kind the bound was declared for, with no call', async () => {
    const { gate: client, calls } = recordingGate();
    const many = { bind: () => ({ kind: 'run' as const, input: { templateId: 'search' as const, params: {} } }) };
    const one = { bind: () => ({ kind: 'run' as const, input: { templateId: 'entity' as const, params: {} } }) };
    const reader = createGateReader(optionsOf(client, { operations: operations({ entity: many, expand: one }).slice(0, 2) }));
    expect(await reader.read({ operation: 'entity', parameters: { ref } }, never)).toEqual({ status: 'refused', code: 'bound-mismatch' });
    expect(await reader.read({ operation: 'expand', parameters: { ref } }, never)).toEqual({ status: 'refused', code: 'bound-mismatch' });
    expect(calls.log).toEqual([]);
  });

  it('refuses a deadline too large for a timer, with no call', async () => {
    const { gate: client, calls } = recordingGate();
    expect(await createGateReader(optionsOf(client)).read({ operation: 'entity', parameters: { ref }, limits: { deadlineMs: Number.MAX_SAFE_INTEGER } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(calls.log).toEqual([]);
  });
});

describe('the bound of each operation', () => {
  it('refuses a page size above the bound and fills the default of an absent one', async () => {
    const { reader: gate, calls } = reader();
    expect(await gate.read({ operation: 'expand', parameters: { ref }, limits: { pageSize: 51 } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(await gate.read({ operation: 'expand', parameters: { ref, limit: 5000 } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(await gate.read({ operation: 'expand', parameters: { ref, limit: Number.MAX_SAFE_INTEGER } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(calls.log).toEqual([]);
    await gate.read({ operation: 'expand', parameters: { ref } }, never);
    await gate.read({ operation: 'expand', parameters: { ref }, limits: { pageSize: 10 } }, never);
    await gate.read({ operation: 'expand', parameters: { ref, limit: 7 } }, never);
    expect(calls.runs.map((run) => (run.input as { params: { limit: number } }).params.limit)).toEqual([25, 10, 7]);
  });

  it('gives an entity read one reference and no page', async () => {
    const { reader: gate, calls } = reader();
    expect((await gate.read({ operation: 'entity', parameters: { ref }, limits: { pageSize: 2 } }, never)).status).toBe('refused');
    expect(calls.log).toEqual([]);
  });

  it('fixes a file query at the page of the source: a page size other than it is refused', async () => {
    const { reader: gate, calls } = reader();
    expect((await gate.read({ operation: 'by_name', parameters: { name: 'a' }, limits: { pageSize: 10 } }, never)).status).toBe('refused');
    expect((await gate.read({ operation: 'by_name', parameters: { name: 'a' }, limits: { pageSize: 101 } }, never)).status).toBe('refused');
    expect(calls.log).toEqual([]);
    expect((await gate.read({ operation: 'by_name', parameters: { name: 'a' }, limits: { pageSize: 100 } }, never)).status).toBe('ok');
  });

  it('refuses more references of a kind than the read allows, with no call', async () => {
    const { reader: gate, calls } = reader();
    expect(await gate.read({ operation: 'elements', parameters: { ids: ['a', 'b', 'c', 'd'] } }, never)).toEqual({ status: 'refused', code: 'over-bound' });
    expect(calls.log).toEqual([]);
    expect(MAX_READ_REFS).toBeGreaterThanOrEqual(3);
  });
});
