import { parseReadResult } from '@neburyx-kit/contracts';
import type { AskRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createGateReader, type GateAnswer, type GateOperation } from './gate-reader.js';
import { NODE, never, operationNamed, optionsOf, reading, recordingGate } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };
const elements = { operation: 'elements', parameters: { ids: ['a'] } };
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

  it('carries masked values, an omission and unresolved references as what was not read', async () => {
    const masked = { key: 'iban', state: 'masked' } as const;
    const { gate } = recordingGate({ reading: () => reading({ omitted: true, unresolved: 2, uncounted: 1 }) });
    const withMasked: GateOperation = { ...operationNamed('elements'), project: () => ({ elements: [{ ...NODE, values: [masked] }] }) };
    const result = await createGateReader(optionsOf(gate, { operations: [withMasked], binding: { sourceId: 'src-1', mask: true } })).read(elements, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', elements: [{ values: [masked] }], notRead: [{ code: 'omitted' }, { code: 'unresolved', count: { quality: 'exact', value: 2, scope: 'input' } }] });
  });
});

describe('what the gate answers to a run', () => {
  const askedRun = { operation: 'expand', parameters: { ref } };

  it('answers a runner refusal by its gate code, a missing and an inaccessible source alike', async () => {
    for (const code of ['NOT_FOUND', 'ACCESS_DENIED', 'CONFLICT', 'SOURCE_BUSY']) {
      const { gate } = recordingGate({ run: (): AskRun => ({ status: 'refused', refusal: { name: 'ExtensionRefusal', code } as never }) });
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
    const { gate, calls } = recordingGate({ run: (): AskRun => ({ status: 'ok', result: { templateId: 'linked-entities', result: { status: 'heavy' } } as never }) });
    const result = await createGateReader(optionsOf(gate)).read(askedRun, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', elements: [], notRead: [{ code: 'heavy' }] });
    expect(result).not.toHaveProperty('continuation');
    expect(calls.runs).toHaveLength(1);
  });

  it.each(['page', 'timeout'] as const)('answers a stop on %s as partial with that reason, the elements kept and no continuation', async (stop) => {
    const { gate } = recordingGate();
    const stopped: GateOperation = { ...operationNamed('expand'), project: (_answer: GateAnswer) => ({ elements: [NODE], stop }) };
    const result = await createGateReader(optionsOf(gate, { operations: [stopped] })).read(askedRun, never);
    parsed(result);
    expect(result).toMatchObject({ status: 'partial', elements: [NODE], notRead: [{ code: stop }] });
    expect(result).not.toHaveProperty('continuation');
  });

  it('carries a capped file-query count with its label, scope and notice in data, never in coverage', async () => {
    const answer = { templateId: 'file-query', result: { status: 'ok', intent: 'by-name', count: { quality: 'lowerBound', value: 100, scope: 'rows' }, nodes: [], edges: [], notices: [{ code: 'readBounded' }], warnings: [] } };
    const { gate } = recordingGate({ run: (): AskRun => ({ status: 'ok', result: answer as never }) });
    const file: GateOperation = {
      ...operationNamed('by_name'),
      project: (given) => {
        const { count, notices } = (given as { kind: 'run'; result: typeof answer }).result.result;
        return { elements: [NODE], data: { count, notices }, ...(notices.length > 0 ? { stop: 'page' as const } : {}) };
      },
    };
    const result = await createGateReader(optionsOf(gate, { operations: [file] })).read({ operation: 'by_name', parameters: { name: 'a' } }, never);
    parsed(result);
    expect(result).toMatchObject({ data: { count: { quality: 'lowerBound', value: 100, scope: 'rows' }, notices: [{ code: 'readBounded' }] }, coverage: { retrieved: { quality: 'unknown', scope: 'input' } } });
  });

  it('answers a projection the library rejects as a failure, not as data', async () => {
    const { gate } = recordingGate();
    const bad: GateOperation = { ...operationNamed('entity'), project: () => ({ elements: [{ ref: { sourceId: 's', entityType: 'T', stableId: '1' }, values: [{ key: 'k', state: 'present', dataClass: 'date', text: '2026-02-31' }] }] }) };
    expect(await createGateReader(optionsOf(gate, { operations: [bad] })).read({ operation: 'entity', parameters: { ref } }, never)).toEqual({ status: 'failed', code: 'invalid-projection' });
  });
});
