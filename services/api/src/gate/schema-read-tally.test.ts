import { describe, expect, it } from 'vitest';
import { createTemplateCatalog } from './catalog.js';
import type { ExecuteOutcome } from './executor.js';
import { createSchemaReadTally, TRACKED_TRACES, type SchemaReadTally } from './schema-read-tally.js';
import { createSwitchableGate } from './switchable-gate.js';
import { SCHEMA_INDEXES_ID, schemaIndexesTemplate } from './templates/schema-indexes.js';
import { EMPTY_ALLOWLIST, gateRequest, harness, LOCAL_PRINCIPAL, rowsOf, testCatalog, TestExecutor, testTemplate } from '../testing/gate.js';

const schemaTemplate = createTemplateCatalog({ templates: [schemaIndexesTemplate] }).find(SCHEMA_INDEXES_ID);
if (schemaTemplate === undefined) throw new Error('the catalog holds the schema template');
const catalog = testCatalog([schemaTemplate, testTemplate({ indexNeeds: () => [{ entityType: 'item', property: 'key', accepts: 'any' }] })]);
const allowlist = { ...EMPTY_ALLOWLIST, entityLabels: new Map([['item', 'Item']]), properties: new Set(['key']) };
const ONLINE: ExecuteOutcome = {
  status: 'rows',
  rows: [{ indexes: [{ type: 'RANGE', entityType: 'NODE', name: 'Item', property: 'key', single: true, state: 'ONLINE', constrained: false }], truncated: false }],
};

function gateOver(tally: SchemaReadTally, schema: () => ExecuteOutcome = () => ONLINE) {
  const executor = new TestExecutor((call) => Promise.resolve(call.templateId === SCHEMA_INDEXES_ID ? schema() : rowsOf(1)));
  return { ...harness({ catalog, executor, allowlistFor: () => allowlist, schemaReadTally: tally }), executor };
}

describe('the count of the schema reads of a trace', () => {
  it('counts each schema read the gate makes for the trace, through a data read and through the index reader, and nothing for a reuse', async () => {
    const tally = createSchemaReadTally();
    const counted = tally.track('tr-test');
    const parts = gateOver(tally);
    await parts.gate.run(gateRequest());
    await parts.gate.run(gateRequest());
    await parts.indexes.read({ traceId: 'tr-test', principal: LOCAL_PRINCIPAL, sourceId: 'source-a' });
    await parts.gate.run(gateRequest({ traceId: 'tr-other' }));
    expect(counted.count()).toBe(2);
    expect(parts.executor.calls.filter((call) => call.templateId === SCHEMA_INDEXES_ID)).toHaveLength(3);
  });

  it('counts a schema read that failed, as its event was attempted', async () => {
    const tally = createSchemaReadTally();
    const counted = tally.track('tr-test');
    const parts = gateOver(tally, () => ({ status: 'unavailable', reason: 'unreachable' }));
    await expect(parts.gate.run(gateRequest())).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    expect(counted.count()).toBe(1);
  });

  it('counts through the gate that replaced another during the trace, into the same count', async () => {
    const tally = createSchemaReadTally();
    const counted = tally.track('tr-test');
    const first = gateOver(tally);
    const switchable = createSwitchableGate({ ...first, catalog, close: () => Promise.resolve() });
    await switchable.gate.run(gateRequest());
    const second = gateOver(tally);
    await switchable.swap({ ...second, catalog, close: () => Promise.resolve() });
    await switchable.gate.run(gateRequest());
    expect(counted.count()).toBe(2);
  });

  it('counts nothing more once released, and keeps no entry for it', async () => {
    const tally = createSchemaReadTally(1);
    const counted = tally.track('tr-test');
    tally.settled('tr-test');
    counted.release();
    tally.settled('tr-test');
    expect(counted.count()).toBe(1);
    const next = tally.track('tr-next');
    tally.settled('tr-next');
    expect(next.count()).toBe(1);
  });

  it(`cannot say, rather than count low, for a trace over ${TRACKED_TRACES} counted at once, and stores no trace it does not count`, () => {
    const tally = createSchemaReadTally();
    for (let index = 0; index < 5_000; index += 1) tally.settled(`tr-untracked-${index}`);
    const held = Array.from({ length: TRACKED_TRACES }, (_, index) => tally.track(`tr-${index}`));
    const over = tally.track('tr-over');
    tally.settled('tr-over');
    expect(over.count()).toBeUndefined();
    held[0]?.release();
    expect(tally.track('tr-after').count()).toBe(0);
  });
});
