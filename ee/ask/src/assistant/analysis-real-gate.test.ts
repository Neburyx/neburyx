import { parseAuditDetail, type AuditEvent, type ElementRefs, ElementsScope, ExtensionRequest, SummaryReading } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS, createCoverageStore, createEvidenceStore, createHostDispatch, createReadRecord, getElementsOperation, getElementsTool, installAnalysisTools } from '@neburyx/ee-assistant-agent';
import { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';
import { describe, expect, it } from 'vitest';
import { createShownReader } from '../../../../services/api/src/exports/shown-reader.js';
import { createCoverageService } from '../../../../services/api/src/graph/coverage-service.js';
import { createElementsReader } from '../../../../services/api/src/graph/elements-reader.js';
import { createReadRefsService } from '../../../../services/api/src/graph/read-refs-service.js';
import { parseMapping } from '../../../../services/api/src/mapping/load.js';
import { analysisRolesOf } from '../../../../services/api/src/mapping/roles.js';
import { NO_DEGREE_VERDICTS } from '../../../../services/api/src/source-test/usability.js';
import { communitySeams } from '../../../../services/api/src/seams/community-seams.js';
import type { AuditSink } from '../../../../services/api/src/seams/seams.js';
import type { ExecuteCall, ExecuteOutcome } from '../../../../services/api/src/gate/executor.js';
import { TestExecutor, TEST_REFERENCE_KEYS } from '../../../../services/api/src/testing/gate.js';
import { baseSource, fileOf } from '../../../../services/api/src/testing/mapping.js';
import { redactItems } from '../../../../services/api/src/gate/redact/index.js';
import { plainNode, plainRelationship } from '../../../../services/api/src/testing/normalize-fixtures.js';
import { principalFixture } from '../../../../services/api/src/testing/principal-fixture.js';
import { communityAccess } from '../../../../services/api/src/testing/source-access.js';
import { testSourceGate } from '../../../../services/api/src/testing/source-gate.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../../../../services/api/src/testing/search-fixtures.js';
import { SHAPES } from '../testing/analysis-rig.js';
import { readAnalysisInput, type AnalysisInput } from './analysis-input.js';
import { EDGE_ROLE, NODE_ROLES } from './projection/roles.js';

const POLICY = { names: { maxElements: 'MAX_ELEMENTS', maxEdges: 'MAX_EDGES', maxPathLength: 'MAX_PATH', maxCycles: 'MAX_CYCLES', maxSteps: 'MAX_STEPS', deadlineMs: 'DEADLINE', maxWorkers: 'WORKERS' }, maxWorkersCeiling: 64 };
const SETTINGS = { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: 1 };
const PHONE = '+1-212-555-0100';
/** The property the mapping's derived rule names as its stop list: the gate reads it from the row and marks the node, and no text or event holds it. */
const STOP_PROPERTY = 'isCommonHolder';
const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const idsOf = (call: ExecuteCall): readonly string[] => (call.parameters.refs as readonly { readonly stableId: string }[]).map((entry) => entry.stableId);

describe.each(SHAPES)('an analysis step over the real gate and the real investigation reader, $name', (s) => {
  const mapping = parseMapping(
    fileOf(
      baseSource({
        id: 'demo',
        entities: [
          { type: s.party, label: 'LabelA', stable_id: 'id', analysis_role: 'actor' },
          { type: s.ident, label: 'LabelI', stable_id: 'ref', search: [s.number], pii: [{ property: s.number, class: 'phone' }], analysis_role: 'identifier', identifier_value_property: s.number },
        ],
        relationships: [{ type: s.plainRel, from: s.party, to: s.ident, stable_id: 'linkId' }],
        derived: [{ id: 'shared-ident', from: s.party, to: s.party, via: [s.plainRel, s.ident, s.plainRel], rule_version: 1, stop_list_property: STOP_PROPERTY }],
      }),
    ),
    'neburyx.yaml',
  );
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const known = new Map<string, ReturnType<typeof plainNode>>([
    ['a-1', plainNode([source.entities[0]?.label ?? ''], { id: 'a-1' }, '4:s:a1')],
    ['a-2', plainNode([source.entities[0]?.label ?? ''], { id: 'a-2' }, '4:s:a2')],
    ['i-1', plainNode([source.entities[1]?.label ?? ''], { ref: 'i-1', [s.number]: PHONE, [STOP_PROPERTY]: false }, '4:s:i1')],
    ['i-9', plainNode([source.entities[1]?.label ?? ''], { ref: 'i-9', [s.number]: PHONE, [STOP_PROPERTY]: true }, '4:s:i9')],
  ]);

  const linkOf = (id: string, from: string, to: string) => ({ r: plainRelationship(s.plainRel, { elementId: `4:s:${from.replace('-', '')}` }, { elementId: `4:s:${to.replace('-', '')}` }, { linkId: id }, `5:s:${id}`), a: known.get(from), b: known.get(to) });
  const links = new Map([['L-1', linkOf('L-1', 'a-1', 'i-1')], ['L-8', linkOf('L-8', 'a-1', 'i-9')], ['L-9', linkOf('L-9', 'a-2', 'i-9')]]);

  /** The gate over a fake source, whose redaction takes the export right off the entity `forbid` names, as an operator's policy does, from the next read on. */
  function build(mask: boolean, investigationSource = 'demo') {
    let unexportable: string | undefined;
    const executor = new TestExecutor(
      withSchema(
        () => schemaAnswer(onlineIndexesOf(source)),
        async (call): Promise<ExecuteOutcome> =>
          call.templateId === 'entity-load-many'
            ? { status: 'rows', rows: idsOf(call).flatMap((id, i) => (known.has(id) ? [{ i, n: known.get(id), dup: false }] : [])) }
            : call.templateId === 'edge-load-many'
              ? { status: 'rows', rows: idsOf(call).flatMap((id, i) => { const found = links.get(id); return found === undefined ? [] : [{ i, dup: false, ...found }]; }) }
              : { status: 'rows', rows: [] },
      ),
    );
    const forbidExport = (items: readonly Record<string, unknown>[], context: Parameters<typeof redactItems>[1]) =>
      redactItems(
        items.map((item) => (Array.isArray(item['nodes']) ? { ...item, nodes: (item['nodes'] as { readonly ref: { readonly stableId: string }; readonly authorization: object }[]).map((node) => (node.ref.stableId === unexportable ? { ...node, authorization: { ...node.authorization, canExport: false } } : node)) } : item)),
        context,
      );
    const gateEvents: unknown[] = [];
    const defaults = communitySeams();
    const seams = { policy: defaults.policy, coordinator: defaults.coordinator, audit: { record: (event: unknown) => (gateEvents.push(event), Promise.resolve()) } as AuditSink, readAudit: { record: (event: unknown) => (gateEvents.push(event), Promise.resolve()) } as AuditSink };
    const parts = testSourceGate(mapping, { executor, seams, referenceKeys: TEST_REFERENCE_KEYS, redact: forbidExport });
    const access = communityAccess(mapping);
    const logger = { warn: () => undefined };
    const readRefs = createReadRefsService({ gate: parts.gate, access, audit: seams.audit, logger });
    const coverageService = createCoverageService({ access, verdicts: NO_DEGREE_VERDICTS, audit: seams.audit, logger });
    const shownReader = createShownReader({ access, readRefs, coverage: coverageService });
    const turn = new AbortController();
    const reader = createElementsReader({ mapping, shownReader, investigations: { stored: async () => ({ investigation: { id: 'inv-1', sourceId: investigationSource, sourceState: 'available' } }) as never }, access, principal: principalFixture, traceId: 'tr-1', signal: turn.signal });
    const seen: { readonly scope: ElementsScope; readonly refs: ElementRefs }[] = [];
    const request = {
      principalId: principalFixture.id,
      principalRole: 'investigator',
      previewOn: true,
      traceId: 'tr-1',
      signal: turn.signal,
      audit: { record: async () => undefined },
      askSourceReadable: async () => undefined,
      investigationReadable: async () => undefined,
      readElements: async (scope: ElementsScope, refs: ElementRefs): Promise<SummaryReading> => (seen.push({ scope, refs }), reader(scope, refs)),
    } as unknown as ExtensionRequest;
    const events: AuditEvent[] = [];
    const durable = () => ({ record: async (event: AuditEvent) => void events.push(event) });
    const record = createReadRecord();
    const dispatch = createHostDispatch({
      request,
      scope: { sourceId: 'demo', investigationId: 'inv-1', mask },
      durable,
      ceilings: { steps: 12, reads: 400, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
      limits: { steps: { setting: 'STEPS', max: 12 }, pages: { setting: 'PAGES', max: 20 }, references: { setting: 'REFERENCES', max: 100 }, concurrentReads: { setting: 'CONCURRENT', max: 2 }, hops: { setting: 'HOPS', max: 4 }, rows: { setting: 'ROWS' } },
      newId: (() => {
        let counter = 0;
        return () => `id-${(counter += 1)}`;
      })(),
      operations: [getElementsOperation()],
      bindings: { get_elements: { operation: 'get_elements' } },
      record,
    });
    const evidence = createEvidenceStore(durable);
    const starter = getElementsTool({ sourceId: 'demo', record: evidence.record });
    const implementation = dispatch.readTool(starter.spec);
    if (implementation === undefined) throw new Error('the dispatch holds no reader');
    dispatch.addTool({ implementation: starter.wrap(implementation), kind: 'read', operation: 'get_elements', rowsAtMost: starter.rowsAtMost, counts: starter.counts });
    const inputs: AnalysisInput[] = [];
    const install = installAnalysisTools({
      dispatch,
      sourceId: 'demo',
      analysisRoles: () => analysisRolesOf(source),
      settings: SETTINGS,
      policy: POLICY,
      readInput: async (access) => {
        const input = await readAnalysisInput({ request, scope: { sourceId: 'demo', investigationId: 'inv-1', mask }, viewKeys: [], recorded: access.recorded, roles: access.roles, limits: { maxElements: ANALYSIS_LIMIT_DEFAULTS.maxElements, maxEdges: ANALYSIS_LIMIT_DEFAULTS.maxEdges }, charge: access.charge, release: access.release, signal: access.signal, tool: access.tool });
        inputs.push(input);
        return input;
      },
      record,
      coverage: createCoverageStore(durable),
      roles: { actorRole: NODE_ROLES.actor, identifierRole: NODE_ROLES.identifier, linkRole: EDGE_ROLE },
      runner: analysisRunnerForTest(SETTINGS),
    });
    const call = async (name: string, args: Record<string, unknown>) => {
      const text = await dispatch.dispatch({ callId: `call-${events.length}`, name, args }, control());
      return { text, result: JSON.parse(text.split('\n')[0] ?? '{}') as Record<string, unknown> };
    };
    const entityLoads = (): ExecuteCall[] => executor.calls.filter((made) => made.templateId === 'entity-load-many');
    const forbid = (stableId: string): void => void (unexportable = stableId);
    return { call, dispatch, events, seen, inputs, install, entityLoads, record, forbid };
  }

  const refs = ['a-1', 'a-2'].map((stableId) => ({ sourceId: 'demo', entityType: s.party, stableId })).concat([{ sourceId: 'demo', entityType: s.ident, stableId: 'i-1' }]);

  it('reads again exactly the references the registered read returned, for the bound source, investigation and mask, charges each call to the turn, and takes the roles from the mapping', async () => {
    const rig = build(true);
    expect(rig.install.installed).toEqual(['find_cycles', 'rank_and_group', 'shared_identifiers']);
    const read = await rig.call('get_elements', { entities: refs, relationships: [] });
    expect(read.result.status).toBe('ok');
    expect(rig.dispatch.counts().reads).toBe(1);
    expect(rig.record.refs().entities).toHaveLength(3);
    const loadsAfterRead = rig.entityLoads().length;

    const step = await rig.call('shared_identifiers', { basis: 'both' });
    // three entities read and no relationship: it runs, and answers partial for that
    expect(step.result).toMatchObject({ status: 'partial', omitted: [{ code: 'no-relationship-read' }] });
    expect(rig.seen).toHaveLength(2);
    const [registered, input] = rig.seen;
    expect(input?.scope).toMatchObject({ sourceId: 'demo', investigationId: 'inv-1', mask: true, signal: rig.dispatch.signal });
    expect(registered?.scope).toMatchObject({ sourceId: 'demo', investigationId: 'inv-1', mask: true });
    expect(input?.refs.entities.map((ref) => ref.stableId).sort()).toEqual(['a-1', 'a-2', 'i-1']);
    expect([input?.refs.edges.length, input?.refs.aggregates.length, input?.refs.derived.length]).toEqual([0, 0, 0]);
    const loaded = rig.entityLoads().slice(loadsAfterRead).flatMap(idsOf).sort();
    expect(loaded).toEqual(['a-1', 'a-2', 'i-1']);
    expect(new Set(rig.entityLoads().map((made) => made.sourceId))).toEqual(new Set(['demo']));
    expect(rig.dispatch.counts().reads).toBe(2);
    expect(rig.dispatch.counts().reached).toBeUndefined();
  });

  it('masks the identifier value at the gate, so the projection and every record of the step hold none', async () => {
    const rig = build(true);
    await rig.call('get_elements', { entities: refs, relationships: [] });
    const step = await rig.call('shared_identifiers', { basis: 'both' });
    const [input] = rig.inputs;
    if (input?.status !== 'ok') throw new Error('the input was not read');
    expect(input.report.maskedValues.reduce((total, entry) => total + ('value' in entry.count ? entry.count.value : 0), 0)).toBe(1);
    expect(input.retrieval).toMatchObject({ reads: 1, nodes: 3, edges: 0, unresolved: 0, leftOutForExport: false });
    expect(JSON.stringify([step.text, rig.events, input.projection])).not.toContain(PHONE);
  });

  it('holds the same records with the mask off, with the value read and still absent from the model\'s text and the events', async () => {
    const rig = build(false);
    await rig.call('get_elements', { entities: refs, relationships: [] });
    const step = await rig.call('shared_identifiers', { basis: 'both' });
    expect(rig.seen.every((made) => made.scope.mask === false)).toBe(true);
    expect(JSON.stringify([step.text, rig.events])).not.toContain(PHONE);
  });

  const stored = { form: 'stored' as const, sourceId: 'demo', type: s.plainRel, from: s.party, to: s.ident, stableId: 'L-1' };

  it('leaves out a relationship one of whose ends the person may no longer export when the analysis reads it, with its values, and says so in the result\'s sentence', async () => {
    const rig = build(false);
    await rig.call('get_elements', { entities: refs, relationships: [stored] });
    rig.forbid('i-1');
    const step = await rig.call('shared_identifiers', { basis: 'both' });
    const [input] = rig.inputs;
    if (input?.status !== 'ok') throw new Error('the input was not read');
    expect(rig.seen[1]?.refs.edges.map((ref) => ref.stableId)).toEqual(['L-1']);
    expect(input.retrieval).toMatchObject({ edges: 0, leftOutForExport: true });
    expect(input.projection.edges).toEqual([]);
    expect(input.projection.nodes.map((node) => node.ref.stableId).sort()).toEqual(['a-1', 'a-2']);
    expect(step.text).toContain('some elements the person may not export were left out');
    expect(JSON.stringify([step.text, rig.events, input.projection])).not.toContain(PHONE);
  });

  it('reads a stored relationship whose two ends the turn read through the gate with its ends, and puts it in the projection as a link', async () => {
    const rig = build(true);
    await rig.call('get_elements', { entities: refs, relationships: [stored] });
    const loadsAfterRead = rig.entityLoads().length;
    const step = await rig.call('shared_identifiers', { basis: 'both' });
    expect(step.result.status).toBe('ok');
    const [input] = rig.inputs;
    if (input?.status !== 'ok') throw new Error('the input was not read');
    expect(rig.seen[1]?.refs.edges).toEqual([{ sourceId: 'demo', type: s.plainRel, from: s.party, to: s.ident, stableId: 'L-1' }]);
    expect(input.retrieval).toMatchObject({ edges: 1, leftOutForExport: false, unresolved: 0 });
    expect(rig.entityLoads().slice(loadsAfterRead)).not.toHaveLength(0);
    expect(input.projection.edges).toHaveLength(1);
    const [edge] = input.projection.edges;
    expect(edge).toMatchObject({ ref: stored, from: refs[0], to: refs[2] });
    expect(input.projection.nodes.map((node) => node.ref.stableId).sort()).toEqual(['a-1', 'a-2', 'i-1']);
    expect(step.text).not.toContain('may not export');
  });

  it('answers the gate\'s own refusal of the investigation as a denied event, with no input and no run, and a read of the same refusal the same way', async () => {
    const rig = build(true, 'other');
    rig.record.add({ entities: refs, edges: [], aggregates: [], derived: [] });
    await expect(rig.call('find_cycles', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(rig.inputs).toHaveLength(0);
    const [event] = rig.events;
    expect(parseAuditDetail(event?.detail).step).toMatchObject({ tool: 'find_cycles', outcome: 'denied', cost: { reads: 0, pages: 0, rows: 0 } });
    expect(rig.entityLoads()).toHaveLength(0);
  });

  const listedRefs = ['a-1', 'a-2'].map((stableId) => ({ sourceId: 'demo', entityType: s.party, stableId })).concat([{ sourceId: 'demo', entityType: s.ident, stableId: 'i-9' }]);
  const listedLinks = ['L-8', 'L-9'].map((stableId) => ({ form: 'stored' as const, sourceId: 'demo', type: s.plainRel, from: s.party, to: s.ident, stableId }));

  it.each([true, false])('leaves out an identifier the gate marked from its stop-list property, counts it exact, and holds the property in no text or event (mask %s)', async (mask) => {
    const rig = build(mask);
    await rig.call('get_elements', { entities: listedRefs, relationships: listedLinks });
    const step = await rig.call('shared_identifiers', { basis: 'node' });
    const [input] = rig.inputs;
    if (input?.status !== 'ok') throw new Error('the input was not read');
    expect(input.retrieval).toMatchObject({ nodes: 3, edges: 2, unresolved: 0, leftOutForExport: false });
    expect(input.projection.nodes.map((node) => node.ref.stableId).sort()).toEqual(['a-1', 'a-2']);
    expect(input.projection.edges).toEqual([]);
    expect(input.report.stopListedIdentifiers).toEqual({ quality: 'exact', value: 1, scope: 'input' });
    expect(step.text).toContain('Identifiers left out because they are on a stop list: 1 (exact).');
    expect(JSON.stringify(step.result)).not.toContain('i-9');
    expect(JSON.stringify([step.text, rig.events, input.projection])).not.toContain(STOP_PROPERTY);
  });

  it('keeps an identifier whose stop-list property is false, and the other tools keep the marked one', async () => {
    const rig = build(false);
    await rig.call('get_elements', { entities: [...refs, ...listedRefs.slice(2)], relationships: [stored, ...listedLinks] });
    const shared = await rig.call('shared_identifiers', { basis: 'node' });
    expect(shared.text).toContain('Identifiers left out because they are on a stop list: 1 (exact).');
    const [sharedInput] = rig.inputs;
    if (sharedInput?.status !== 'ok') throw new Error('the input was not read');
    expect(sharedInput.projection.nodes.map((node) => node.ref.stableId).sort()).toEqual(['a-1', 'a-2', 'i-1']);
    const ranked = await rig.call('rank_and_group', { measure: 'degree' });
    const rankedInput = rig.inputs[1];
    if (rankedInput?.status !== 'ok') throw new Error('the input was not read');
    expect(rankedInput.projection.nodes.map((node) => node.ref.stableId).sort()).toEqual(['a-1', 'a-2', 'i-1', 'i-9']);
    expect(ranked.text).not.toContain('stop list');
  });
});
