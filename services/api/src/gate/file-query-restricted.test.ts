import { createHash } from 'node:crypto';
import { auditDetailSchema, type AskFolder, type AskIntent } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createFileQueryRunner } from '../ask/file-query-run.js';
import type { Seams } from '../seams/seams.js';
import { auditing, mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { fileQueryDepsOf } from './file-query.js';

const TEXT = 'MATCH (p:Person) WHERE p.id = $id RETURN p';
const SHA = createHash('sha256').update(TEXT, 'utf8').digest('hex');
const intent: AskIntent = { name: 'q', parameters: ['id'], kind: 'query', query: { text: TEXT, sha256: SHA } };
const folder: AskFolder = {
  sourceIds: ['alpha'],
  source: () => ({ classification: { text: '', sha256: '' }, intents: [intent] }),
  intent: (_sourceId, name) => (name === intent.name ? intent : undefined),
};

const mapping = mappingOf(
  sourceWith('alpha', {
    entities: [
      { type: 'person', label: 'Person', stable_id: 'id', pii: ['name'] },
      { type: 'item', label: 'Item', stable_id: 'id' },
    ],
    relationships: [{ type: 'OWNS', from: 'person', to: 'item' }],
  }),
);
const declaredTypesOf = () => ({ entityTypes: new Set(['person', 'item']), relationshipTypes: new Set(['OWNS']) });

function rig(hidden: Hidden, audit?: Seams['readAudit']) {
  const executor = new TestExecutor(() => Promise.resolve({ status: 'rows', rows: [] }));
  const record = auditing();
  const lost: object[] = [];
  const seams = { ...record.seams, policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: hidden }), ...(audit === undefined ? {} : { readAudit: audit }) };
  const { gate } = testSourceGate(mapping, { executor, seams, declaredTypesOf, fileQueries: fileQueryDepsOf(() => folder), logger: { warn: (fields) => void lost.push(fields) } });
  const runner = createFileQueryRunner({ gate });
  const run = (mask: boolean, name = intent.name) =>
    runner.run({ traceId: 'tr-r', principal: LOCAL_PRINCIPAL, sourceId: 'alpha', intent: name, values: { id: 'VALUE-MARKER' }, mask }).then(
      () => 'ok',
      (error: { code?: string; details?: { reason?: string } }) => `${error.code}:${error.details?.reason}`,
    );
  return { run, executor, record, lost };
}

const REFUSED = 'INVALID_REQUEST:file-query-restricted';

describe('a file query for a person a type is hidden from', () => {
  it.each([
    ['an entity type', { entityTypes: ['item'] }],
    ['a relationship type', { relationshipTypes: ['OWNS'] }],
    ['both', { entityTypes: ['item'], relationshipTypes: ['OWNS'] }],
  ])('is refused before it is sent when %s is hidden, masked or not', async (_name, hidden) => {
    const { run, executor, record } = rig(hidden);
    expect([await run(false), await run(true)]).toEqual([REFUSED, REFUSED]);
    expect(executor.calls).toEqual([]);
    expect(record.events).toHaveLength(2);
    expect(record.events[0]).toMatchObject({ action: 'ask.file_query', result: 'refused', detail: { fileQuery: { intent: 'q', queryHash: SHA }, reason: 'file-query-restricted' } });
    expect(JSON.stringify(record.events)).not.toMatch(/MATCH|VALUE-MARKER|OWNS|item/);
  });

  it('is refused the same when the request names no query of the folder, so nothing is told of the folder, and the event names the rule', async () => {
    const { run, record } = rig({ entityTypes: ['item'] });
    expect(await run(false, 'unheard-of')).toBe(REFUSED);
    expect(record.events.map((event) => [event.result, event.detail])).toEqual([['refused', { fileQuery: {}, reason: 'file-query-restricted' }]]);
    expect(auditDetailSchema.safeParse(record.events[0]?.detail).success).toBe(true);
  });

  it('keeps its refusal when its event cannot be stored, and reports the lost event', async () => {
    const { run, lost } = rig({ entityTypes: ['item'] }, { record: () => Promise.reject(new Error('the sink is down')) });
    expect(await run(false)).toBe(REFUSED);
    expect(lost).toMatchObject([{ event: 'gate.audit_failed', action: 'ask.file_query' }]);
  });

  it('runs for a person nothing is hidden from', async () => {
    const { run, executor } = rig({});
    expect(await run(false)).toBe('ok');
    expect(executor.calls).toHaveLength(1);
  });
});
