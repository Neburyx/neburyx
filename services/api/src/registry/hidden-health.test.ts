import { rmSync } from 'node:fs';
import { sourcesResponseSchema, sourceTestReportSchema } from '@neburyx/contracts';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { DEGREE_PROBE_ID } from '../gate/templates/degree-probe.js';
import { SCHEMA_INDEXES_ID } from '../gate/templates/schema-indexes.js';
import { SCHEMA_TOKENS_ID } from '../gate/templates/schema-tokens.js';
import { STABLE_ID_DUPLICATES_ID } from '../gate/templates/stable-id-duplicates.js';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel } from '../mapping/model.js';
import { communitySeams } from '../seams/community-seams.js';
import { FAILURE_SENTENCES, NOT_CHECKED_SINCE_START } from '../source-test/reasons.js';
import { readStoredReport } from '../source-test/stored-report.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { ruledFileOf } from '../testing/file-rules.js';
import { fittingIndexes, fittingTokens, NO_DUPLICATES } from '../testing/fitting-schema.js';
import { DECLARED, hiddenMapping, hiddenSource, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { fakeSourceTester, fittingSchemaAnswer, serverExecutor } from '../testing/source-tester.js';
import { makeWebRoot } from '../testing/web-root.js';
import { identityHashOf } from './identity-hash.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const ME = LOCAL_IDENTITY.principal.id;

type Schema = (call: ExecuteCall) => ExecuteOutcome;

const fitting: Schema = fittingSchemaAnswer;
const EXPANDS = [{ name: 'Expand(All)', details: '(n)-[r]->()', dbHits: 3 }];
const REFUSED: ExecuteOutcome = { status: 'unavailable', reason: 'refused' };

/** No constraint behind any index, so every stable ID is scanned for duplicates. */
const scanned =
  (scan: Schema = () => ({ status: 'rows', rows: [NO_DUPLICATES] }), rest: Schema = fitting): Schema =>
  (call) => {
    if (call.templateId === STABLE_ID_DUPLICATES_ID) return scan(call);
    if (call.templateId !== SCHEMA_INDEXES_ID) return rest(call);
    const { indexes } = fittingIndexes(call.parameters);
    return { status: 'rows', rows: [{ indexes: indexes.map((index) => ({ ...index, constrained: false })), truncated: false }] };
  };

const without =
  (kind: 'labels' | 'types', name: string): Schema =>
  (call) => {
    if (call.templateId !== SCHEMA_TOKENS_ID) return fitting(call);
    const tokens = fittingTokens(call.parameters);
    return { status: 'rows', rows: [{ ...tokens, [kind]: tokens[kind].filter((each) => each !== name) }] };
  };

const reading =
  (templateId: string, name: string, answer: ExecuteOutcome, rest: Schema = fitting): Schema =>
  (call) => (call.templateId === templateId && call.cypher.includes(name) ? answer : rest(call));

const UNREADABLE_PRIVILEGES: ExecuteOutcome = { status: 'rows', rows: [{ unexpected: 'x' }] };

async function answers(mapping: MappingModel, hidden: Hidden | undefined, schema: Schema, privileges?: ExecuteOutcome) {
  const store = memoryStoreWith({ sources: [{ id: 'demo', alias: 'demo', state: 'unknown', stateReason: null, synthetic: true, lastTestAt: null }] });
  const parts = fakeSourceTester(mapping, serverExecutor(undefined, privileges, schema), store);
  const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store, mapping, declaredTypesOf: DECLARED, sourceTester: parts.tester, seams: { ...communitySeams(), policy: restrictingPolicy(hidden === undefined ? {} : { [ME]: hidden }) } });
  const tested = await app.inject({ method: 'POST', url: '/v1/sources/demo/test' });
  expect(tested.statusCode).toBe(200);
  const listed = await app.inject({ url: '/v1/sources' });
  expect(listed.statusCode).toBe(200);
  const [item] = sourcesResponseSchema.parse(listed.json()).items;
  return { report: sourceTestReportSchema.parse(tested.json()), item };
}

/** The source with a rule for one role, so the product knows what is hidden from somebody. */
const ruled = (rule: Record<string, readonly string[]>): MappingModel => parseMapping(ruledFileOf(hiddenSource({ hidden_types: { investigator: rule } })), 'neburyx.yaml');

const VAULT: Hidden = { entityTypes: ['vault'] };
const withVault = ruled({ entities: ['vault'] });

/** The same source as it would be declared if it had no vault at all. */
const NO_VAULT = {
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', search: ['id'] },
    { type: 'member', label: 'Person', stable_id: 'memberId' },
    { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person' },
    { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId' },
  ],
  derived: [{ id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1 }],
  patterns: [{ id: 'own-item', name: 'Own item', template: 'linked-entities', bind: { anchor: 'person', target: 'person', via: 'OWNS' } }],
  style_rules: [],
  demo_case: undefined,
};

describe('the health of a source as a person with a hidden type is told it', () => {
  it.each<[string, Schema, Schema]>([
    ['a hidden label that no node carries', fitting, without('labels', 'Vault')],
    ['a hidden relationship type that does not exist', fitting, without('types', 'KEPT_IN')],
    ['a repeated stable ID of a hidden type', scanned(), scanned(reading(STABLE_ID_DUPLICATES_ID, 'Vault', { status: 'rows', rows: [{ duplicated: 2 }] }, () => ({ status: 'rows', rows: [NO_DUPLICATES] })))],
    ['a refused scan of a hidden type', scanned(), scanned(reading(STABLE_ID_DUPLICATES_ID, 'Vault', REFUSED, () => ({ status: 'rows', rows: [NO_DUPLICATES] })))],
    ['an unreadable scan of a hidden type', scanned(), scanned(reading(STABLE_ID_DUPLICATES_ID, 'Vault', { status: 'rows', rows: [] }, () => ({ status: 'rows', rows: [NO_DUPLICATES] })))],
    ['a refused degree probe of a hidden type', fitting, reading(DEGREE_PROBE_ID, 'Vault', REFUSED)],
    ['a degree a hidden relationship type cannot give cheaply', fitting, reading(DEGREE_PROBE_ID, 'KEPT_IN', { status: 'rows', rows: [{ outgoing: 0, incoming: 0 }], plan: EXPANDS })],
  ])('is the same with and without %s', async (_name, healthy, failing) => {
    const clean = await answers(withVault, VAULT, healthy);
    expect(clean.item?.state).toBe(clean.report.state);
    expect(await answers(withVault, VAULT, failing)).toEqual(clean);
    // the failure is one somebody who sees the type is told of
    expect(await answers(withVault, undefined, failing)).not.toEqual(await answers(withVault, undefined, healthy));
  });

  it('still says read-only is not verified when a hidden label is missing and the privileges cannot be read', async () => {
    const clean = await answers(withVault, VAULT, fitting, UNREADABLE_PRIVILEGES);
    expect(clean.report.state).toBe('degraded');
    expect(await answers(withVault, VAULT, without('labels', 'Vault'), UNREADABLE_PRIVILEGES)).toEqual(clean);
    expect((await answers(withVault, undefined, without('labels', 'Vault'), UNREADABLE_PRIVILEGES)).report.state).toBe('unavailable');
  });

  it('goes on to the types they see after a refused scan of a hidden one', async () => {
    const mapping = ruled({ entities: ['item'] });
    const hidden: Hidden = { entityTypes: ['item'] };
    const failing = scanned(reading(STABLE_ID_DUPLICATES_ID, 'Item', REFUSED, () => ({ status: 'rows', rows: [NO_DUPLICATES] })));
    expect(await answers(mapping, hidden, failing)).toEqual(await answers(mapping, hidden, scanned()));
  });

  it('is what a source without the hidden entity type would give', async () => {
    const failing = scanned(reading(STABLE_ID_DUPLICATES_ID, 'Vault', REFUSED, () => ({ status: 'rows', rows: [NO_DUPLICATES] })), without('types', 'OPENS'));
    const hidden = await answers(withVault, VAULT, failing);
    expect(hidden.report.degreeChecks.types.map((entry) => entry.entityType)).toEqual(['person', 'item']);
    expect(hidden).toEqual(await answers(hiddenMapping(NO_VAULT), undefined, scanned()));
  });

  it('keeps the degree verdict of a type they see when a hidden relationship type joins it', async () => {
    const withOpens = ruled({ relationships: ['OPENS'] });
    const hidden: Hidden = { relationshipTypes: ['OPENS'] };
    const noOpens = hiddenMapping({
      relationships: [
        { type: 'KNOWS', from: 'person', to: 'person' },
        { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId' },
        { type: 'OWNS', from: 'person', to: 'vault' },
        { type: 'KEPT_IN', from: 'item', to: 'vault' },
      ],
      derived: [{ id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1 }],
      patterns: [{ id: 'own-item', name: 'Own item', template: 'linked-entities', bind: { anchor: 'person', target: 'person', via: 'OWNS' } }],
    });
    const schema = reading(DEGREE_PROBE_ID, 'OPENS', { status: 'rows', rows: [{ outgoing: 0, incoming: 0 }], plan: EXPANDS });
    const seen = await answers(withOpens, hidden, schema);
    expect(seen.report.degreeChecks.types.map((entry) => [entry.entityType, entry.result])).toEqual([['person', 'cheap'], ['item', 'cheap'], ['vault', 'cheap']]);
    expect(seen).toEqual(await answers(noOpens, undefined, fitting));
    expect((await answers(withOpens, undefined, schema)).report.degreeChecks.types.map((entry) => [entry.entityType, entry.result])).toEqual([['person', 'not-cheap'], ['item', 'cheap'], ['vault', 'not-cheap']]);
  });
});

describe('the listed state of a source for a person with a hidden type', () => {
  async function listedAfterRecovery(failingFindings: Schema) {
    const [source] = withVault.sources;
    if (source === undefined) throw new Error('the mapping has no source');
    const store = memoryStoreWith({ sources: [{ id: 'demo', alias: 'demo', state: 'unknown', stateReason: null, synthetic: true, lastTestAt: null }] });
    await fakeSourceTester(withVault, serverExecutor(undefined, undefined, failingFindings), store).tester.run({ traceId: 'trace', principal: LOCAL_IDENTITY.principal, sourceId: 'demo' });
    const reached = store.checks[0]?.report;
    if (reached === undefined) throw new Error('nothing was stored');
    // a later test that did not reach the source, and then a ping that did: the row shows the check that reached it again
    await store.recordSourceCheck({ id: 'unreached', report: { ...reached, checkedAt: '2026-11-02T11:00:00.000Z', outcome: 'fail', state: 'unavailable', stateReason: FAILURE_SENTENCES.timeout, server: null, versionSupported: null, operations: [], readOnlyCheck: 'not-verified', loginCanWrite: null, mappingChecks: { status: 'not-run', findings: [] }, degreeChecks: { status: 'not-run', foundOn: null, types: [], warnings: [] } }, identityHash: identityHashOf(source), configHash: source.configHash, triggeredBy: null });
    const [row] = await store.listSources();
    if (row !== undefined) Object.assign(row, { state: reached.state, stateReason: reached.stateReason });
    const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store, mapping: withVault, declaredTypesOf: DECLARED, seams: { ...communitySeams(), policy: restrictingPolicy({ [ME]: VAULT }) } });
    return sourcesResponseSchema.parse((await app.inject({ url: '/v1/sources' })).json()).items[0];
  }

  it('is that of the check that reached the source, worked out from what they see', async () => {
    const clean = await listedAfterRecovery(fitting);
    expect(await listedAfterRecovery(without('labels', 'Vault'))).toEqual(clean);
  });
});

describe('a report an earlier version stored, as a person with a hidden type is told it', () => {
  /** The server refuses the privilege listing, as a Community one does, and the earlier version kept no word on whether a listing could be read. */
  async function listedFromEarlierReport(schema: Schema) {
    const [source] = withVault.sources;
    if (source === undefined) throw new Error('the mapping has no source');
    const unchecked = () => memoryStoreWith({ sources: [{ id: 'demo', alias: 'demo', state: 'unknown', stateReason: null, synthetic: true, lastTestAt: null }] });
    const now = unchecked();
    await fakeSourceTester(withVault, serverExecutor(undefined, undefined, schema), now).tester.run({ traceId: 'trace', principal: LOCAL_IDENTITY.principal, sourceId: 'demo' });
    const reached = now.checks[0]?.report;
    if (reached === undefined) throw new Error('nothing was stored');
    const { privilegesUnreadable: _added, ...earlier } = reached;
    const store = unchecked();
    await store.recordSourceCheck({ id: 'earlier', report: readStoredReport(earlier), identityHash: identityHashOf(source), configHash: source.configHash, triggeredBy: null });
    const [row] = await store.listSources();
    if (row !== undefined) Object.assign(row, { state: reached.state, stateReason: reached.stateReason });
    const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store, mapping: withVault, declaredTypesOf: DECLARED, seams: { ...communitySeams(), policy: restrictingPolicy({ [ME]: VAULT }) } });
    return sourcesResponseSchema.parse((await app.inject({ url: '/v1/sources' })).json()).items[0];
  }

  it('lists the source as not checked where only a hidden failure leaves it untold whether the privileges could be read', async () => {
    expect(await listedFromEarlierReport(fitting)).toMatchObject({ state: 'connected', stateReason: null, lastTest: { outcome: 'pass' } });
    expect(await listedFromEarlierReport(without('labels', 'Vault'))).toMatchObject({ state: 'unknown', stateReason: NOT_CHECKED_SINCE_START, lastTest: null });
  });

  it('still tells a failure they see', async () => {
    expect(await listedFromEarlierReport(without('labels', 'Person'))).toMatchObject({ state: 'unavailable', lastTest: { outcome: 'fail' } });
  });
});
