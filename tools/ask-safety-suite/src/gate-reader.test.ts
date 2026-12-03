import { createHash } from 'node:crypto';
import { createGateReader, type GateOperation } from '@neburyx/ee-ai-runtime';
import type { AskFolder, AskIntent, AskRunScope } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createAskRunnerFactory } from '../../../services/api/src/ask/ask-runner.js';
import { createFileQueryRunner } from '../../../services/api/src/ask/file-query-run.js';
import { fileQueryDepsOf } from '../../../services/api/src/gate/file-query.js';
import type { ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { auditing, mappingOf, sourceWith } from '../../../services/api/src/testing/gate-fixtures.js';
import { LOCAL_PRINCIPAL, recordingObserver, TestExecutor } from '../../../services/api/src/testing/gate.js';
import { testSourceGate } from '../../../services/api/src/testing/source-gate.js';

/** The adapter over the real gate of the core on a synthetic source: the stages the gate runs, its audit rows and the rows it asks the source for, read and refused. */
const TEXT = 'MATCH (p:Person {id: $id})-[k:KNOWS]->(q:Person) RETURN p, k, q';
const ALL_TEXT = 'MATCH (q:Person) WHERE q.id <> $id RETURN q';
const PII_TEXT = 'MATCH (w:Widget {widgetId: $id}) RETURN w.ownerName';
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const intent = (name: string, text: string): AskIntent => ({ name, parameters: ['id'], kind: 'query', query: { text, sha256: sha(text) } });
const allIntents: AskIntent[] = [intent('who-knows', TEXT), intent('owner-name', PII_TEXT), { name: 'all-people', parameters: ['id'], kind: 'query', query: { text: ALL_TEXT, sha256: sha(ALL_TEXT) } }];
const folder: AskFolder = {
  sourceIds: ['alpha'],
  source: () => ({ classification: { text: '', sha256: '' }, intents: allIntents }),
  intent: (_source, name) => allIntents.find((candidate) => candidate.name === name),
};
const node = (elementId: string, id: string) => ({ $type: 'node', elementId, labels: ['Person'], properties: { id } });
const ROW = { p: node('n1', 'p-1'), k: { $type: 'relationship', elementId: 'r1', type: 'KNOWS', startElementId: 'n1', endElementId: 'n2', properties: {} }, q: node('n2', 'p-2') };
const mapping = mappingOf(sourceWith('alpha'));
const personal = mappingOf(sourceWith('alpha', { entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId', title: '{ownerName}', pii: [{ property: 'ownerName', class: 'name' }] }], relationships: [] }));

function rig(over: { answer?: () => Promise<ExecuteOutcome>; mapping?: typeof mapping } = {}) {
  const observer = recordingObserver();
  const executor = new TestExecutor(over.answer ?? (() => Promise.resolve({ status: 'rows', rows: [ROW] })));
  const record = auditing();
  const parts = testSourceGate(over.mapping ?? mapping, { executor, seams: record.seams, observer, fileQueries: fileQueryDepsOf(() => folder) });
  const runnerServices = { fileQueries: createFileQueryRunner({ gate: parts.gate }), mapping: over.mapping ?? mapping } as never;
  const runnerSignal = new AbortController();
  const factory = createAskRunnerFactory(runnerServices)({ principal: LOCAL_PRINCIPAL, traceId: 'tr-1', signal: runnerSignal.signal });
  return { observer, executor, record, factory, runnerSignal };
}

const operation = (factoryName = 'who-knows', onProject: () => void = () => undefined): GateOperation => ({
  descriptor: { name: 'who_knows', version: '1.0.0', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
  bound: { kind: 'file-query', maxPage: 50 },
  bind: (parameters) => ({ kind: 'run', input: { fileQuery: { intent: factoryName, values: { id: String(parameters.id) } } } }),
  project: () => (onProject(), { elements: [] }),
});
const readerOver = (parts: ReturnType<typeof rig>, mask: boolean, factoryName?: string, onProject?: () => void) => {
  const gate = { runner: (scope: AskRunScope) => parts.factory(scope), sourceReadable: () => Promise.resolve() };
  return createGateReader({ gate, binding: { sourceId: 'alpha', mask }, operations: [operation(factoryName, onProject)] });
};
const never = new AbortController().signal;
const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void } => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

describe('a read through the adapter and the real gate', () => {
  it('shows the same stages and the same audit row as the direct call, asking the source for max_page + 1 rows', async () => {
    const direct = rig();
    await direct.factory({ sourceId: 'alpha', mask: false }).run({ fileQuery: { intent: 'who-knows', values: { id: 'p-1' } } });
    const adapted = rig();
    expect((await readerOver(adapted, false).read({ operation: 'who_knows', parameters: { id: 'p-1' } }, never)).status).toBe('ok');
    const stages = adapted.observer.events.map((event) => `${event.stage}:${event.outcome}`);
    expect(stages).toEqual(['resolve:ok', 'validate:ok', 'authorize:ok', 'execute:ok', 'normalize:ok', 'redact:ok', 'audit:ok']);
    expect(stages).toEqual(direct.observer.events.map((event) => `${event.stage}:${event.outcome}`));
    expect(adapted.record.events).toEqual(direct.record.events);
    expect(adapted.record.events).toHaveLength(1);
    expect(adapted.executor.calls[0]?.rowLimit).toBe(51);
    expect(adapted.executor.calls[0]?.parameters).toEqual({ id: 'p-1' });
  });

  it('shows where a refusal that reaches the gate stopped: resolve ok, validate failed, audit ok, no executor call', async () => {
    const parts = rig({ mapping: personal });
    const result = await readerOver(parts, true, 'owner-name').read({ operation: 'who_knows', parameters: { id: 'w-1' } }, never);
    expect(result).toEqual({ status: 'refused', code: 'invalid-request' });
    expect(parts.observer.events.map((event) => `${event.stage}:${event.outcome}`)).toEqual(['resolve:ok', 'validate:failed', 'audit:ok']);
    expect(parts.executor.calls).toHaveLength(0);
    expect(parts.record.events).toHaveLength(1);
    expect(parts.record.events[0]).toMatchObject({ result: 'refused' });
  });

  it('carries a read cut at the page of the source as partial, with the row count and notice the gate gave, and asks for max_page + 1 rows', async () => {
    const rows = Array.from({ length: 51 }, (_unused, index) => ({ q: node(`n${index}`, `p-${index}`) }));
    const parts = rig({ answer: () => Promise.resolve({ status: 'rows', rows }) });
    const result = await readerOver(parts, false, 'all-people').read({ operation: 'who_knows', parameters: { id: 'p-1' } }, never);
    expect(result).toMatchObject({ status: 'partial', notRead: [{ code: 'page' }], data: { count: { quality: 'lowerBound', value: 50, scope: 'rows' }, notices: [{ code: 'readBounded' }] } });
    expect(parts.executor.calls[0]?.rowLimit).toBe(51);
  });

  it('still completes and audits a read in flight when the reader aborts, and hands its result to no one', async () => {
    const entered = deferred<void>();
    const release = deferred<ExecuteOutcome>();
    const parts = rig({
      answer: () => {
        entered.resolve();
        return release.promise;
      },
    });
    const projected = vi.fn();
    const controller = new AbortController();
    const read = readerOver(parts, false, 'who-knows', projected).read({ operation: 'who_knows', parameters: { id: 'p-1' } }, controller.signal);
    await entered.promise;
    controller.abort(new Error('stop'));
    await expect(read).rejects.toThrow('stop');
    expect(parts.record.events).toHaveLength(0);
    release.resolve({ status: 'rows', rows: [ROW] });
    await vi.waitFor(() => expect(parts.record.events).toHaveLength(1));
    expect(parts.record.events[0]).toMatchObject({ action: 'ask.file_query', result: 'success' });
    expect(projected).not.toHaveBeenCalled();
    expect(parts.executor.calls).toHaveLength(1);
  });
});
