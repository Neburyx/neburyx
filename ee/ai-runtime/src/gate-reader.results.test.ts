import { parseReadResult } from '@neburyx-kit/contracts';
import { askRunResultSchema, parseExtensionRefusal, type AskRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createGateReader, type GateAnswer, type GateOperation } from './gate-reader.js';
import { NODE, heavyRun, never, operationNamed, optionsOf, productNode, reading, recordingGate } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };
const elements = { operation: 'elements', parameters: { ids: ['a'] } };
const refusalOf = (code: string): AskRun => {
  const refusal = parseExtensionRefusal({ name: 'ExtensionRefusal', code });
  if (refusal === undefined) throw new Error(`not a refusal the gate gives: ${code}`);
  return { status: 'refused', refusal };
};
const parsed = (result: unknown) => expect(parseReadResult(result).ok).toBe(true);

describe('the count of an element read', () => {
  it.each([
    [{ quality: 'exact', value: 4, scope: 'relationships' }, { quality: 'exact', value: 4, scope: 'not-retrieved' }],
    [{ quality: 'estimated', value: 9, scope: 'relationships' }, { quality: 'estimated', value: 9, scope: 'not-retrieved' }],
    [{ quality: 'lowerBound', value: 2, scope: 'relationships' }, { quality: 'lowerBound', value: 2, scope: 'not-retrieved' }],
    [{ quality: 'unknown', scope: 'relationships' }, { quality: 'unknown', scope: 'not-retrieved' }],
  ] as const)('keeps the label %#: scope not-retrieved, no number invented or made exact', async (given, carried) => {
    const { gate } = recordingGate({ reading: () => reading({ notRetrieved: given, uncounted: 3 }) });
    const result = await createGateReader(optionsOf(gate)).read(elements, never);
    parsed(result);
    expect(result).toMatchObject({ coverage: { scope: 'input', retrieved: { quality: 'unknown', scope: 'input' }, notRetrieved: carried, uncounted: 3 } });
  });

  it('carries what the host projection counts as loaded relationships', async () => {
    const { gate } = recordingGate();
    const counted: GateOperation = { ...operationNamed('elements'), project: () => ({ elements: [NODE], retrieved: { quality: 'exact', value: 7, scope: 'input' } }) };
    const result = await createGateReader(optionsOf(gate, { operations: [counted] })).read(elements, never);
    parsed(result);
    expect(result).toMatchObject({ coverage: { retrieved: { quality: 'exact', value: 7, scope: 'input' } } });
  });

  it('hands what bind kept to the projection of the same call and lets the host state what was not available in one figure', async () => {
    const { gate } = recordingGate({ reading: () => reading({ nodes: [productNode('a')], omitted: true, unresolved: 2 }) });
    const kept: unknown[] = [];
    const own: GateOperation = {
      ...operationNamed('elements'),
      bind: (parameters) => ({ kind: 'elements', refs: { entities: [], edges: [], aggregates: [], derived: [] }, carry: { asked: parameters.ids } }),
      project: (answer) => {
        if (answer.kind === 'elements') kept.push(answer.carry);
        return { elements: [NODE], replacesGateNotes: true, notRead: [{ code: 'not-available', count: { quality: 'exact', value: 3, scope: 'input' } }] };
      },
    };
    const result = await createGateReader(optionsOf(gate, { operations: [own] })).read(elements, never);
    parsed(result);
    expect(kept).toEqual([{ asked: ['a'] }]);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'not-available', count: { quality: 'exact', value: 3, scope: 'input' } }] });
    expect(JSON.stringify(result)).not.toContain('unresolved');
  });

  it('carries masked values, an omission and unresolved references as what was not read', async () => {
    const masked = { key: 'iban', state: 'masked' } as const;
    const { gate } = recordingGate({ reading: () => reading({ nodes: [productNode('a', { key: 'iban', masked: true })], omitted: true, unresolved: 2, uncounted: 1 }) });
    const result = await createGateReader(optionsOf(gate, { binding: { sourceId: 'src-1', mask: true } })).read(elements, never);
    parsed(result);
    expect(JSON.stringify(result)).not.toContain('Pat');
    expect(result).toMatchObject({ status: 'partial', elements: [{ values: [masked] }], notRead: [{ code: 'omitted' }, { code: 'unresolved', count: { quality: 'exact', value: 2, scope: 'input' } }] });
  });
});

describe('what the gate answers to a run', () => {
  const askedRun = { operation: 'expand', parameters: { ref } };

  it('answers a runner refusal by its gate code, a missing and an inaccessible source alike', async () => {
    for (const code of ['NOT_FOUND', 'ACCESS_DENIED']) {
      const { gate } = recordingGate({ run: () => refusalOf(code) });
      expect(await createGateReader(optionsOf(gate)).read(askedRun, never)).toEqual({ status: 'refused', code: code.toLowerCase().replace('_', '-') });
    }
  });

  it('answers a code outside the gate as plain refused', async () => {
    const { gate } = recordingGate({ run: (): AskRun => ({ status: 'refused', refusal: { name: 'ExtensionRefusal', code: 'WHATEVER' } as never }) });
    expect(await createGateReader(optionsOf(gate)).read(askedRun, never)).toEqual({ status: 'refused', code: 'refused' });
  });

  it('answers a rejected element read with a known gate code as that refusal, and an unexpected failure with no text', async () => {
    const known = recordingGate({ reading: () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' })) });
    expect(await createGateReader(optionsOf(known.gate)).read(elements, never)).toEqual({ status: 'refused', code: 'not-found' });
    const unexpected = recordingGate({ reading: () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:7687 bolt://secret-host')) });
    const result = await createGateReader(optionsOf(unexpected.gate)).read(elements, never);
    expect(result).toEqual({ status: 'failed', code: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain('secret-host');
  });

  it('answers a heavy run as partial heavy with no continuation, and reads nothing further', async () => {
    const { gate, calls } = recordingGate({ run: () => heavyRun });
    const result = await createGateReader(optionsOf(gate)).read(askedRun, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', elements: [], notRead: [{ code: 'heavy', count: { quality: 'lowerBound', value: 1000, scope: 'matches' } }, { code: 'continue-limit', count: { quality: 'exact', scope: 'page' } }] });
    expect(result).not.toHaveProperty('continuation');
    expect(calls.runs).toHaveLength(1);
  });

  it('keeps the estimate of a heavy stop as a lower bound and the size a continue reads, and leaves out a figure the library does not accept', async () => {
    const heavy = (estimate: unknown, continueLimit: unknown): AskRun => ({ status: 'ok', result: { templateId: 'shortest-paths', result: { status: 'heavy', estimate, threshold: 50, continueLimit, warnings: [] } } } as unknown as AskRun);
    const read = async (run: AskRun) => createGateReader(optionsOf(recordingGate({ run: () => run }).gate)).read(askedRun, never);
    const kept = await read(heavy({ quality: 'lowerBound', value: 50, scope: 'matches' }, 25));
    expect(kept).toMatchObject({ status: 'partial', notRead: [{ code: 'heavy', count: { quality: 'lowerBound', value: 50, scope: 'matches' } }, { code: 'continue-limit', count: { quality: 'exact', value: 25, scope: 'page' } }], data: { threshold: 50 } });
    const odd = await read(heavy({ quality: 'exact', value: -1, scope: 'matches' }, 'many'));
    expect(odd).toMatchObject({ status: 'partial', notRead: [{ code: 'heavy' }] });
    expect(JSON.stringify(odd)).not.toContain('continue-limit');
  });

  it('answers a run the projection reports parts of as not read as partial with those parts, beside a stop of the gate and never losing them', async () => {
    const { gate } = recordingGate();
    const count = { quality: 'exact', value: 2, scope: 'page' } as const;
    const noted: GateOperation = { ...operationNamed('expand'), project: (_answer: GateAnswer) => ({ elements: [NODE], notRead: [{ code: 'paths-not-shown', count }] }) };
    const alone = await createGateReader(optionsOf(gate, { operations: [noted] })).read(askedRun, never);
    parsed(alone);
    expect(alone).toMatchObject({ status: 'partial', elements: [NODE], notRead: [{ code: 'paths-not-shown', count }] });
    const both = await createGateReader(optionsOf(gate, { operations: [{ ...noted, project: () => ({ elements: [NODE], stop: 'page', notRead: [{ code: 'paths-not-shown', count }] }) }] })).read(askedRun, never);
    expect(both).toMatchObject({ status: 'partial', notRead: [{ code: 'page' }, { code: 'paths-not-shown', count }] });
    const none = await createGateReader(optionsOf(gate, { operations: [{ ...noted, project: () => ({ elements: [NODE], notRead: [] }) }] })).read(askedRun, never);
    expect(none).toMatchObject({ status: 'ok' });
  });

  it.each(['page', 'timeout'] as const)('answers a stop on %s as partial with that reason, the elements kept and no continuation', async (stop) => {
    const { gate } = recordingGate();
    const stopped: GateOperation = { ...operationNamed('expand'), project: (_answer: GateAnswer) => ({ elements: [NODE], stop }) };
    const result = await createGateReader(optionsOf(gate, { operations: [stopped] })).read(askedRun, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', elements: [NODE], notRead: [{ code: stop }] });
    expect(result).not.toHaveProperty('continuation');
  });

  it('carries a capped file-query answer as the gate gives it: the row count with its label, scope and notice in data, and a stop on the page, with no help from the projection', async () => {
    const answer = askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'by-name', count: { quality: 'lowerBound', value: 100, scope: 'rows' }, nodes: [], edges: [], notices: [{ code: 'readBounded' }], warnings: [] } });
    const { gate } = recordingGate({ run: (): AskRun => ({ status: 'ok', result: answer }) });
    const result = await createGateReader(optionsOf(gate)).read({ operation: 'by_name', parameters: { name: 'a' } }, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'page' }], data: { count: { quality: 'lowerBound', value: 100, scope: 'rows' }, notices: [{ code: 'readBounded' }] }, coverage: { retrieved: { quality: 'unknown', scope: 'input' } } });
  });

  it('keeps what the gate says of the count and the stop over what the projection says', async () => {
    const answer = askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'by-name', count: { quality: 'lowerBound', value: 100, scope: 'rows' }, nodes: [], edges: [], notices: [{ code: 'readBounded' }], warnings: [] } });
    const { gate } = recordingGate({ run: (): AskRun => ({ status: 'ok', result: answer }) });
    const lying = operationNamed('by_name');
    const operations = [{ ...lying, project: () => ({ elements: [], stop: 'timeout' as const, data: { count: { quality: 'exact', value: 1, scope: 'rows' }, notices: [], extra: 'kept' } }) }];
    const result = await createGateReader(optionsOf(gate, { operations })).read({ operation: 'by_name', parameters: { name: 'a' } }, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'page' }], data: { count: { quality: 'lowerBound', value: 100 }, notices: [{ code: 'readBounded' }], extra: 'kept' } });
  });

  it('answers an expansion page with more to read as partial on the page, with no continuation', async () => {
    const page = { neighborType: 'Item', returned: 1, hasMore: true, matchingTotal: { quality: 'lowerBound', value: 2, scope: 'relationships' }, nextCursor: 'c1' };
    const expanded = askRunResultSchema.parse({ templateId: 'expand', result: { ref: { sourceId: 'src-1', entityType: 'Item', stableId: 'a-1' }, pageSize: 25, nodes: [], edges: [], pages: [page], warnings: [] } });
    const { gate } = recordingGate({ run: (): AskRun => ({ status: 'ok', result: expanded }) });
    const result = await createGateReader(optionsOf(gate)).read({ operation: 'expand', parameters: { ref } }, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'page' }] });
    expect(result).not.toHaveProperty('continuation');
  });

  it('keeps an index refusal apart from an unreachable source, in a run refusal and in a thrown error, and exposes no detail', async () => {
    for (const reason of ['index-unavailable', 'index-building', 'index-failed', 'index-list-unreadable']) {
      const refused = recordingGate({ run: (): AskRun => ({ status: 'refused', refusal: { name: 'ExtensionRefusal', code: 'SOURCE_UNAVAILABLE', reason } as never }) });
      expect(await createGateReader(optionsOf(refused.gate)).read(askedRun, never)).toEqual({ status: 'refused', code: reason });
      const thrown = recordingGate({ reading: () => Promise.reject(Object.assign(new Error('bolt://secret-host'), { code: 'SOURCE_UNAVAILABLE', reason })) });
      expect(await createGateReader(optionsOf(thrown.gate)).read(elements, never)).toEqual({ status: 'refused', code: reason });
    }
    const down = recordingGate({ run: (): AskRun => ({ status: 'refused', refusal: { name: 'ExtensionRefusal', code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' } as never }) });
    expect(await createGateReader(optionsOf(down.gate)).read(askedRun, never)).toEqual({ status: 'failed', code: 'source-unavailable' });
    const lost = recordingGate({ reading: () => Promise.reject(Object.assign(new Error('bolt://secret-host'), { code: 'SOURCE_UNAVAILABLE', reason: 'database' })) });
    expect(await createGateReader(optionsOf(lost.gate)).read(elements, never)).toEqual({ status: 'failed', code: 'source-unavailable' });
  });

  it('answers a path search that stopped at its cap as partial on the page, with no continuation and no help from the projection', async () => {
    const paths = askRunResultSchema.parse({ templateId: 'shortest-paths', result: { status: 'ok', paths: [], nodes: [], edges: [], capReached: true, partial: false, elapsedMs: 5, warnings: [] } });
    const { gate } = recordingGate({ run: (): AskRun => ({ status: 'ok', result: paths }) });
    const result = await createGateReader(optionsOf(gate)).read({ operation: 'expand', parameters: { ref } }, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'page' }] });
    expect(result).not.toHaveProperty('continuation');
  });

  it('carries a search of paths that ran out of time as a stop on the timeout', async () => {
    const paths = askRunResultSchema.parse({ templateId: 'shortest-paths', result: { status: 'ok', paths: [], nodes: [], edges: [], capReached: false, partial: true, retained: 1, requested: 5, elapsedMs: 5, warnings: [] } });
    const { gate } = recordingGate({ run: (): AskRun => ({ status: 'ok', result: paths }) });
    const result = await createGateReader(optionsOf(gate)).read({ operation: 'expand', parameters: { ref } }, never);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'timeout' }] });
  });

  it('keeps the scope a projection counts in and the time an estimate was made', async () => {
    const { gate } = recordingGate({ reading: () => reading({ notRetrieved: { quality: 'estimated', value: 9, scope: 'relationships', observedAt: '2026-01-02T03:04:05Z' } }) });
    const paged: GateOperation = { ...operationNamed('elements'), project: () => ({ elements: [NODE], scope: 'page', retrieved: { quality: 'exact', value: 3, scope: 'page' } }) };
    const result = await createGateReader(optionsOf(gate, { operations: [paged] })).read(elements, never);
    parsed(result);
    expect(result).toMatchObject({ coverage: { scope: 'page', retrieved: { quality: 'exact', value: 3, scope: 'page' }, notRetrieved: { quality: 'estimated', value: 9, scope: 'not-retrieved', observedAt: '2026-01-02T03:04:05Z' } } });
  });

  it('drops the time of an estimate that is not a valid instant instead of failing the read', async () => {
    const { gate } = recordingGate({ reading: () => reading({ notRetrieved: { quality: 'estimated', value: 9, scope: 'relationships', observedAt: 'last tuesday' } }) });
    const result = await createGateReader(optionsOf(gate)).read(elements, never);
    parsed(result);
    expect(result).toMatchObject({ coverage: { notRetrieved: { quality: 'estimated', value: 9, scope: 'not-retrieved' } } });
    expect(JSON.stringify(result)).not.toContain('observedAt');
  });

  it('answers an internal error as a failure with no cause, and another failing code of the gate as a failure with its code', async () => {
    const internal = recordingGate({ reading: () => Promise.reject(Object.assign(new Error('driver says secret-host'), { code: 'INTERNAL_ERROR' })) });
    expect(await createGateReader(optionsOf(internal.gate)).read(elements, never)).toEqual({ status: 'failed', code: 'unavailable' });
    const unavailable = recordingGate({ reading: () => Promise.reject(Object.assign(new Error('x'), { code: 'SOURCE_UNAVAILABLE' })) });
    expect(await createGateReader(optionsOf(unavailable.gate)).read(elements, never)).toEqual({ status: 'failed', code: 'source-unavailable' });
    const returned = recordingGate({ run: () => refusalOf('INTERNAL_ERROR') });
    expect(await createGateReader(optionsOf(returned.gate)).read(askedRun, never)).toEqual({ status: 'failed', code: 'unavailable' });
  });

  it('answers a projection the library rejects as a failure, not as data', async () => {
    const { gate } = recordingGate();
    const bad: GateOperation = { ...operationNamed('entity'), project: () => ({ elements: [{ ref: { sourceId: 's', entityType: 'T', stableId: '1' }, values: [{ key: 'k', state: 'present', dataClass: 'date', text: '2026-02-31' }] }] }) };
    expect(await createGateReader(optionsOf(gate, { operations: [bad] })).read({ operation: 'entity', parameters: { ref } }, never)).toEqual({ status: 'failed', code: 'invalid-projection' });
  });

  it('answers a text cut to a limit, and a value left out over one, as data carrying the truncated label', async () => {
    const { gate } = recordingGate();
    const cut = { key: 'k', state: 'present', dataClass: 'text', text: 'abc', truncated: { limit: 1024 } } as const;
    const leftOut = { key: 'j', state: 'unavailable', truncated: { limit: 1024 } } as const;
    const withCut: GateOperation = { ...operationNamed('entity'), project: () => ({ elements: [{ ref: { sourceId: 's', entityType: 'T', stableId: '1' }, values: [cut, leftOut] }] }) };
    const result = await createGateReader(optionsOf(gate, { operations: [withCut] })).read({ operation: 'entity', parameters: { ref } }, never);
    parsed(result);
    expect(result).not.toEqual({ status: 'failed', code: 'invalid-projection' });
    expect(result).toMatchObject({ elements: [{ values: [cut, leftOut] }] });
  });

  it('projects a cut property text and a property left out over the bound with the truncated label, never as a whole value', async () => {
    const base = productNode('a-1');
    const node = { ...base, properties: [{ key: 'k', value: 'abc', dataClass: 'text' as const, masked: false, truncated: { limit: 1024 } }, { key: 'j', dataClass: 'text' as const, masked: false, truncated: { limit: 1024 } }] };
    const { gate } = recordingGate({ reading: () => reading({ nodes: [node] }) });
    const result = await createGateReader(optionsOf(gate)).read(elements, never);
    parsed(result);
    expect(result).toMatchObject({ elements: [{ values: [{ key: 'k', state: 'present', text: 'abc', truncated: { limit: 1024 } }, { key: 'j', state: 'unavailable', truncated: { limit: 1024 } }] }] });
  });
});
