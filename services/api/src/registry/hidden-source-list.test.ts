import { rmSync } from 'node:fs';
import { sourcesResponseSchema, sourceTestReportSchema, type MappingFinding, type SourceTestReport } from '@neburyx/contracts';
import pino from 'pino';
import { stringify } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { SourceRow } from '../db/sources-repository.js';
import { UnrecordedRules } from '../errors.js';
import { parseMapping } from '../mapping/load.js';
import { SCHEMA_TOKENS_ID } from '../gate/templates/schema-tokens.js';
import { communitySeams } from '../seams/community-seams.js';
import { reportFromServer } from '../source-test/report.js';
import { FAILURE_SENTENCES, NOT_CHECKED_SINCE_START, RULES_DIFFER_REASON } from '../source-test/reasons.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, hiddenSource, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { fakeSourceTester, fittingSchemaAnswer, serverExecutor } from '../testing/source-tester.js';
import { makeWebRoot } from '../testing/web-root.js';
import { identityHashOf } from './identity-hash.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = hiddenMapping();
const [source] = mapping.sources;
if (source === undefined) throw new Error('the mapping has no source');
const ME = LOCAL_IDENTITY.principal.id;
const VAULT: Hidden = { entityTypes: ['vault'] };
const NAMES_A_VAULT = /vault|KEPT_IN|OPENS/i;
const CHECKED_AT = '2026-11-02T10:00:00.000Z';

const fail = (message: string, fields: Partial<MappingFinding>): MappingFinding => ({ severity: 'fail', check: 'label', ...fields, message }) as MappingFinding;
const PERSON_FAILS = fail('entity type "person" (label "Person"): no node carries the label', { entityType: 'person' });
const VAULT_FAILS = fail('entity type "vault" (label "Vault"): no node carries the label', { entityType: 'vault' });
const KEPT_FAILS = fail('relationship "KEPT_IN" (item to vault): no relationship of the type exists', { check: 'relationship-type', relationshipType: 'KEPT_IN', from: 'item', to: 'vault' });

const server = { name: 'Neo4j Kernel', version: '5.26.32', edition: 'community' as const, product: 'Neo4j', versionSupported: true, operations: [] };

function degreesOf(types: readonly (readonly [string, 'cheap' | 'not-cheap', readonly string[]])[]) {
  const entries = types.map(([entityType, result, relationshipTypes]) => ({ entityType, result, basis: result === 'cheap' ? ('degree-operator' as const) : ('expand' as const), relationshipTypes: [...relationshipTypes] }));
  const warnings = entries.filter((entry) => entry.result !== 'cheap').map((entry) => `Degree counts are estimated for ${entry.entityType}: no cheap per-type degree index`);
  return { status: warnings.length === 0 ? ('pass' as const) : ('warn' as const), foundOn: 'Neo4j 5.26.32', types: entries, warnings };
}

const DEGREES = degreesOf([
  ['person', 'not-cheap', ['KNOWS', 'OWNS', 'OPENS']],
  ['item', 'not-cheap', ['OWNS', 'KEPT_IN']],
  ['vault', 'cheap', ['OWNS', 'KEPT_IN', 'OPENS']],
]);

const reportWith = (findings: readonly MappingFinding[], degrees = DEGREES): SourceTestReport =>
  sourceTestReportSchema.parse(reportFromServer(source, server, false, CHECKED_AT, { mapping: { status: findings.some((finding) => finding.severity === 'fail') ? 'fail' : 'pass', findings: [...findings] }, degrees }));

interface Listed {
  readonly hidden?: Hidden;
  readonly reports?: readonly SourceTestReport[];
  /** What the row holds; absent, what the last report says. */
  readonly row?: Partial<SourceRow>;
  /** The record holds other rules for the source than the process does. */
  readonly unrecorded?: boolean;
}

async function listed({ hidden, reports = [], row, unrecorded = false }: Listed) {
  const store = memoryStoreWith({ sources: [{ id: 'demo', alias: 'demo', state: 'unknown', stateReason: null, synthetic: true, lastTestAt: null }] });
  for (const [index, report] of reports.entries()) await store.recordSourceCheck({ id: `check-${String(index)}`, report, identityHash: identityHashOf(source), configHash: source.configHash } as never);
  if (row !== undefined) {
    const [held] = await store.listSources();
    if (held !== undefined) Object.assign(held, row);
  }
  const declaredTypesOf: typeof DECLARED = unrecorded ? (sourceId) => ({ ...DECLARED(sourceId), confirmRules: () => Promise.reject(new UnrecordedRules()) }) : DECLARED;
  const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store, mapping, declaredTypesOf, seams: { ...communitySeams(), policy: restrictingPolicy(hidden === undefined ? {} : { [ME]: hidden }) } });
  const response = await app.inject({ url: '/v1/sources' });
  expect(response.statusCode).toBe(200);
  const [item] = sourcesResponseSchema.parse(response.json()).items;
  if (item === undefined) throw new Error('no source is listed');
  return { item, body: response.body, store };
}

describe('the source list of a person with a hidden type', () => {
  it('counts what they may see and names no demo case of a hidden type', async () => {
    const { item, body } = await listed({ hidden: VAULT });
    expect(item.mappingSummary).toEqual({ entityTypes: 3, relationshipTypes: 2, derivedRules: 1 });
    expect(item.demoCase).toBeNull();
    expect(body).not.toMatch(NAMES_A_VAULT);
    const whole = (await listed({})).item;
    expect(whole.mappingSummary).toEqual({ entityTypes: 4, relationshipTypes: 5, derivedRules: 2 });
    expect(whole.demoCase).toEqual({ entityType: 'vault', stableId: 'v1', caseRef: 'CASE-1' });
  });

  it('makes each degree verdict of the relationships they may see, and never calls nothing a pass', async () => {
    const apart = reportWith([], degreesOf([['person', 'cheap', ['KNOWS', 'OWNS']], ['person', 'not-cheap', ['OPENS']], ['item', 'not-cheap', ['OWNS', 'KEPT_IN']]]));
    const partly = (await listed({ hidden: { relationshipTypes: ['OPENS'] }, reports: [apart] })).item;
    expect(partly.lastTest).toMatchObject({ degreeStatus: 'warn', degreeWarnings: ['Degree counts are estimated for item: no cheap per-type degree index'] });
    const whole = (await listed({ reports: [apart] })).item;
    expect(whole.lastTest?.degreeWarnings).toEqual(['Degree counts are estimated for person: no cheap per-type degree index', 'Degree counts are estimated for item: no cheap per-type degree index']);
    const none = (await listed({ hidden: VAULT, reports: [reportWith([], degreesOf([['vault', 'not-cheap', ['OWNS', 'KEPT_IN', 'OPENS']]]))] })).item;
    expect(none.lastTest).toMatchObject({ degreeStatus: 'not-run', degreeWarnings: [] });
  });

  it('writes the state reason again from the findings they may see, counting no other', async () => {
    const report = reportWith([VAULT_FAILS, PERSON_FAILS, KEPT_FAILS]);
    const { item, body } = await listed({ hidden: VAULT, reports: [report] });
    expect(item.state).toBe('unavailable');
    expect(item.stateReason).toBe(`The mapping does not fit the source: ${PERSON_FAILS.message}. Fix the source, then run test-source or test it from the Sources page.`);
    expect(body).not.toMatch(NAMES_A_VAULT);
    expect((await listed({ reports: [report] })).item.stateReason).toBe(report.stateReason);
  });

  it('works the state out from the check that reached the source, and says it is not checked where there is none', async () => {
    const hiddenOnly = await listed({ hidden: VAULT, reports: [reportWith([VAULT_FAILS])] });
    expect(hiddenOnly.item).toMatchObject({ state: 'connected', stateReason: null });
    const unreported = await listed({ hidden: VAULT, row: { state: 'unavailable', stateReason: reportWith([VAULT_FAILS]).stateReason } });
    expect(unreported.item).toMatchObject({ state: 'unknown', stateReason: NOT_CHECKED_SINCE_START });
    for (const each of [hiddenOnly, unreported]) expect(each.body).not.toMatch(NAMES_A_VAULT);
  });

  it.each([
    ['findings on what is hidden among others', [VAULT_FAILS, PERSON_FAILS, KEPT_FAILS], [PERSON_FAILS], DEGREES, DEGREES],
    ['findings on what is hidden and no other', [VAULT_FAILS, KEPT_FAILS], [], DEGREES, DEGREES],
    ['degree verdicts of what is hidden', [], [], degreesOf([['person', 'cheap', ['KNOWS', 'OWNS']], ['person', 'not-cheap', ['OPENS']], ['vault', 'not-cheap', ['OWNS']]]), degreesOf([['person', 'cheap', ['KNOWS', 'OWNS']]])],
  ] as const)('answers for a source with %s as for one without it: the same state, reason, counts and warnings', async (_what, findings, visible, degrees, visibleDegrees) => {
    const held = await listed({ hidden: VAULT, reports: [reportWith(findings, degrees)] });
    const absent = await listed({ hidden: VAULT, reports: [reportWith(visible, visibleDegrees)] });

    expect(held.item).toEqual(absent.item);
    expect(held.body).toBe(absent.body);
    // the two do differ for a person nothing is hidden from
    expect((await listed({ reports: [reportWith(findings, degrees)] })).body).not.toBe((await listed({ reports: [reportWith(visible, visibleDegrees)] })).body);
  });

  it.each([FAILURE_SENTENCES.unreachable, RULES_DIFFER_REASON])('serves a sentence the product fixed as it is: %s', async (sentence) => {
    const { item } = await listed({ hidden: VAULT, row: { state: 'unavailable', stateReason: sentence } });
    expect(item.stateReason).toBe(sentence);
  });

  it('holds nothing of the mapping, the demo case or a check of a source whose recorded rules are not those of the process', async () => {
    const reports = [reportWith([VAULT_FAILS, PERSON_FAILS])];
    const whole = (await listed({ reports })).item;
    const { item, body } = await listed({ reports, unrecorded: true });
    expect(whole.demoCase).not.toBeNull();
    expect(item).toEqual({ id: 'demo', alias: 'demo', state: 'unavailable', stateReason: RULES_DIFFER_REASON, readOnly: true, synthetic: true, lastTestAt: CHECKED_AT, lastTest: null, mappingSummary: null, demoCase: null });
    expect(body).not.toMatch(/vault|person|KEPT_IN|OPENS|CASE-1|Neo4j/i);
  });
});

describe('the answer of a source test for a person with a hidden type', () => {
  const emptySchema = serverExecutor(undefined, undefined, (call) => (call.templateId === SCHEMA_TOKENS_ID ? { status: 'rows', rows: [{ labels: [], types: [] }] } : fittingSchemaAnswer(call)));

  /** The mapping with the rule of the file that the test of a source reads each role's view from. */
  const ruled = parseMapping(stringify({ auth: { mode: 'user_based' }, sources: [hiddenSource({ hidden_types: { viewer: { entities: ['vault'] } } })] }, { aliasDuplicateObjects: false }), 'neburyx.yaml');

  async function tested(hidden: Hidden | undefined, executor = emptySchema, of = mapping) {
    const parts = fakeSourceTester(of, executor);
    const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store: parts.store, mapping: of, declaredTypesOf: DECLARED, sourceTester: parts.tester, seams: { ...communitySeams(), policy: restrictingPolicy(hidden === undefined ? {} : { [ME]: hidden }) } });
    const response = await app.inject({ method: 'POST', url: '/v1/sources/demo/test' });
    expect(response.statusCode).toBe(200);
    return { report: sourceTestReportSchema.parse(response.json()), body: response.body, stored: parts.store.checks[0]?.report };
  }

  it('leaves out every finding, verdict and count of what they may not see, and stores all of it', async () => {
    const { report, body, stored } = await tested(VAULT);
    expect(body).not.toMatch(NAMES_A_VAULT);
    expect(report.outcome).toBe('fail');
    expect(report.state).toBe('unavailable');
    expect(report.mappingChecks.status).toBe('fail');
    expect(report.mappingChecks.findings.map((finding) => finding.entityType ?? finding.relationshipType)).toEqual(['person', 'member', 'item', 'KNOWS', 'OWNS']);
    expect(report.mappingSummary).toEqual({ entityTypes: 3, relationshipTypes: 2, derivedRules: 1 });
    expect(JSON.stringify(stored)).toMatch(NAMES_A_VAULT);
    expect(stored?.mappingSummary.entityTypes).toBe(4);
  });

  /** A server with every name the mapping asks for but those left out. */
  const serverWithout = (labels: readonly string[], types: readonly string[]) =>
    serverExecutor(undefined, undefined, (call) => {
      const whole = fittingSchemaAnswer(call);
      if (call.templateId !== SCHEMA_TOKENS_ID || whole.status !== 'rows') return whole;
      const [row] = whole.rows as readonly { readonly labels: readonly string[]; readonly types: readonly string[] }[];
      return { status: 'rows', rows: [{ labels: (row?.labels ?? []).filter((label) => !labels.includes(label)), types: (row?.types ?? []).filter((type) => !types.includes(type)) }] };
    });
  const withoutTimes = (body: string): string => body.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'TIME').replace(/"(elapsedMs|latencyMs|durationMs)":\d+/g, '"$1":0');

  it('answers over a server that lacks only what is hidden as over one that lacks nothing', async () => {
    const lacking = serverWithout(['Vault'], ['KEPT_IN', 'OPENS']);
    const held = await tested(VAULT, lacking, ruled);
    const absent = await tested(VAULT, serverWithout([], []), ruled);

    expect(withoutTimes(held.body)).toBe(withoutTimes(absent.body));
    // the two do differ for a person nothing is hidden from
    expect((await tested(undefined, lacking, ruled)).report.outcome).toBe('fail');
    expect((await tested(undefined, serverWithout([], []), ruled)).report.outcome).not.toBe('fail');
  });

  it('is the whole report when nothing is hidden', async () => {
    const { report, stored } = await tested(undefined);
    expect(report).toEqual(stored);
  });
});
