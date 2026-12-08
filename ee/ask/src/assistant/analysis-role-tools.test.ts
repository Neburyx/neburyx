import { FLOW_SUMMARY_COVERAGE_KEY } from '@neburyx-kit/agent-kit';
import { flowSummaryBehaviourFailures, flowSummaryContractCases, sharedIdentifiersContractCases, toolContractFailures } from '@neburyx-kit/agent-kit/testing';
import type { Projection } from '@neburyx-kit/contracts';
import { entityViewKey, parseAuditDetail, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS, starterAnalysisTools } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { SHAPES, analysisRig, link, node, prop, rolesOf, runnerFor, type Shape } from '../testing/analysis-rig.js';
import { EDGE_ROLE, NODE_ROLES } from './projection/roles.js';
import { analysisReadOf } from './starter-read.js';
import { checkToolPolicy, policyToolOf } from './tool-policy.js';

const POLICY = { operations: [], ceilings: { steps: 12 } };
const WINDOW = { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 3600 };
type Output = Record<string, unknown>;
const outputOf = (result: Record<string, unknown>): Output => result.output as Output;
const listOf = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);
const moves = (s: Shape, from: GraphNode, to: GraphNode, id: string, amount: string | undefined, at: string | undefined, masked = false): GraphEdge =>
  link(s.rel, from, to, id, [
    ...(amount === undefined ? [] : [prop(s.amount, masked ? undefined : amount, 'number', masked)]),
    ...(at === undefined ? [] : [prop(s.when, at, 'dateTime')]),
    prop(s.code, 'xu'),
  ]);

describe.each(SHAPES)('flow_summary, $name', (s) => {
  const [a, b, c, z] = ['A', 'B', 'C', 'Z'].map((id) => node(s.party, id)) as [GraphNode, GraphNode, GraphNode, GraphNode];
  const nodes = [a, b, c, z];
  const flows = [moves(s, a, z, 'E1', '100', '2026-03-01T10:00:00Z'), moves(s, b, z, 'E2', '90', '2026-03-01T10:05:00Z'), moves(s, z, c, 'E3', '95', '2026-03-01T10:10:00Z')];
  const make = (edges: GraphEdge[] = flows, over: Partial<Parameters<typeof analysisRig>[0]> = {}) => analysisRig({ nodes, edges, roles: rolesOf(s), ...over });

  describe('what is refused before anything is read', () => {
    it.each([{ linkRole: 'other' }, { linkRole: '' }, { linkRole: 'VALUE' }])('refuses %j as invalid arguments and reads nothing', async (extra) => {
      const rig = make();
      const { result } = await rig.call('flow_summary', { ...WINDOW, ...extra });
      expect(result).toEqual({ status: 'failed', code: 'invalid-arguments' });
      expect(rig.reads).toHaveLength(0);
    });

    it.each(['projection', 'query', 'limit', 'source', 'mask'])('refuses a call that names %s', async (field) => {
      const rig = make();
      expect((await rig.call('flow_summary', { ...WINDOW, [field]: 'x' })).result).toEqual({ status: 'failed', code: 'invalid-arguments' });
      expect(rig.reads).toHaveLength(0);
    });

    it.each([
      ['a reversed window', { windowStart: WINDOW.windowEnd, windowEnd: WINDOW.windowStart }, 'invalid-settings'],
      ['a day that does not exist', { windowStart: '2026-02-30T00:00:00Z' }, 'invalid-settings'],
      ['a missing field', { minLinks: undefined }, 'invalid-arguments'],
    ])('refuses %s before any run', async (_name, over, code) => {
      const rig = make();
      const { result } = await rig.call('flow_summary', { ...WINDOW, ...over });
      expect(result).toEqual({ status: 'failed', code });
      expect(rig.reads).toHaveLength(0);
    });
  });

  it('counts an aggregate of the value link by its span, so a fan of aggregates is a fan; the flow line names the centre with its labelled counts', async () => {
    const folded = (from: GraphNode, first: string, last: string): GraphEdge => ({ ...link(s.rel, from, z, `X${from.ref.stableId}`), ref: { sourceId: 'src', aggregate: { type: s.rel, from: from.ref, to: z.ref } }, memberCount: { quality: 'exact', value: 2, scope: 'members' }, observedFirst: first, observedLast: last });
    const inside = [a, b, c].map((from) => folded(from, '2026-03-01T01:00:00Z', '2026-03-01T02:00:00Z'));
    const { result } = await make(inside).call('flow_summary', WINDOW);
    expect(result.status).toBe('partial');
    expect(listOf(result.omitted).map((entry) => entry.code)).toEqual(['rapid-movement-member-data-unavailable']);
    const [fan, ...others] = listOf(outputOf(result).fanIn);
    expect(others).toEqual([]);
    expect(fan).toMatchObject({ node: z.ref, status: 'fan', counterparts: [a.ref, b.ref, c.ref] });
    const read = analysisReadOf('flow_summary', JSON.stringify(result), ['The input read holds 4 nodes and 3 links; the result lists 1 findings.']);
    expect(read?.findings.map((finding) => [finding.words, finding.nodes])).toEqual([['fan-in: links 6, counterparts 3', [z.ref]], ...[a, b, c].map((from) => ['fan-out: links 2, counterparts 1', [from.ref]])]);
    const before = await make([a, b, c].map((from) => folded(from, '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z'))).call('flow_summary', WINDOW);
    expect(listOf(outputOf(before.result).fanIn)).toEqual([]);
  });

  it('pins the link role: given as the projection\'s role or left out, the answer is the same', async () => {
    const left = await make().call('flow_summary', WINDOW);
    const given = await make().call('flow_summary', { ...WINDOW, linkRole: 'value' });
    expect(left.result.status).toBe('ok');
    expect(given.result.output).toEqual(left.result.output);
  });

  it('answers fan-in, fan-out and rapid movement with labelled counts, keeps units apart and cites the coverage under a key of the turn', async () => {
    const rig = make();
    const { result, text } = await rig.call('flow_summary', WINDOW);
    expect(result.status).toBe('ok');
    const output = outputOf(result);
    expect(listOf(output.fanIn).length).toBeGreaterThan(0);
    expect(listOf(output.rapidMovement).length).toBeGreaterThan(0);
    for (const entry of [...listOf(output.fanIn), ...listOf(output.fanOut), ...listOf(output.rapidMovement)]) for (const item of listOf(entry.counts)) expect(item.count).toMatchObject({ quality: 'exact' });
    expect(listOf(result.citations).filter((citation) => citation.kind === 'coverage')).toEqual([{ kind: 'coverage', key: 'c1' }]);
    expect(text).toContain('never of the source');
  });

  it('reports a link with an amount and no time as skipped missing-time, and does not count it', async () => {
    const rig = make([...flows, moves(s, c, z, 'E4', '10', undefined)]);
    const { result } = await rig.call('flow_summary', WINDOW);
    const skipped = outputOf(result).skipped as { fan: { code: string }[] };
    expect(skipped.fan.map((entry) => entry.code)).toContain('missing-time');
  });

  it('does not score an unavailable amount either: the link still counts in the fan, and the amounts left out are counted', async () => {
    const unreadable = (id: string, from: GraphNode, at: string): GraphEdge => link(s.rel, from, z, id, [prop(s.amount, undefined, 'number'), prop(s.when, at, 'dateTime'), prop(s.code, 'xu')]);
    const rig = make([moves(s, a, z, 'E1', '100', '2026-03-01T10:00:00Z'), unreadable('E2', b, '2026-03-01T10:05:00Z')]);
    const { result, text } = await rig.call('flow_summary', WINDOW);
    expect(result.status).toBe('ok');
    expect(listOf(outputOf(result).fanIn).length).toBeGreaterThan(0);
    expect(listOf(outputOf(result).rapidMovement)).toEqual([]);
    expect(text).toContain('masked, unavailable or unreadable: 1 (exact)');
    expect(text).toContain('Unavailable values in the input: 1 (exact)');
    expect(parseAuditDetail(rig.events[0]?.detail).step?.parameters).toEqual(expect.arrayContaining([{ name: 'omittedAmounts', count: 1, quality: 'exact' }, { name: 'unavailableValues', count: 1, quality: 'exact' }]));
  });

  it('names in the run record the elements its input reads returned in this step, and not an earlier reference the gate withholds on the re-read', async () => {
    const returned: { nodes: GraphNode[]; edges: GraphEdge[] } = { nodes: [], edges: [] };
    const rig = make(flows, {
      reader: (refs) => {
        const held = (ref: GraphNode['ref']) => ref.stableId !== z.ref.stableId && refs.entities.some((asked) => asked.stableId === ref.stableId);
        // every read of the step: the references, then the ends of the relationships they returned that they did not
        const page = { nodes: nodes.filter((entity) => held(entity.ref)), edges: flows.filter((edge) => 'stableId' in edge.ref && edge.ref.from !== z.ref.stableId && edge.ref.to !== z.ref.stableId && refs.edges.some((asked) => asked.stableId === ('stableId' in edge.ref ? edge.ref.stableId : ''))) };
        returned.nodes.push(...page.nodes);
        returned.edges.push(...page.edges);
        return { nodes: page.nodes, edges: page.edges, unresolved: 0, omitted: true, notRetrieved: { quality: 'exact', value: 0, scope: 'page' }, uncounted: 0 };
      },
    });
    const ran = await rig.dispatch.run({ callId: 'c-1', name: 'flow_summary', args: WINDOW }, { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
    expect(returned.nodes.length).toBeGreaterThan(0);
    expect(ran.entry.references).toEqual(expect.arrayContaining(returned.nodes.map((entity) => entityViewKey(entity.ref))));
    expect(ran.entry.references).toHaveLength(returned.nodes.length + returned.edges.length);
    expect(ran.entry.references).not.toContain(entityViewKey(z.ref));
  });

  it('writes the declared thresholds as counts in the step event and hashes the window', async () => {
    const rig = make([moves(s, a, z, 'E1', '100', '2026-03-01T10:00:00Z')]);
    await rig.call('flow_summary', WINDOW);
    const parameters = parseAuditDetail(rig.events[0]?.detail).step?.parameters ?? [];
    expect(parameters).toEqual(expect.arrayContaining([{ name: 'minLinks', count: 2 }, { name: 'maxDelaySeconds', count: 3600 }]));
    expect(parameters.filter((parameter) => parameter.name === 'windowStart' || parameter.name === 'windowEnd').every((parameter) => parameter.sha256 !== undefined && parameter.count === undefined)).toBe(true);
  });

  it('does not score a masked amount: the link still counts in the fan, the sentence and the step event count the amounts left out', async () => {
    const masked = [moves(s, a, z, 'E1', '100', '2026-03-01T10:00:00Z'), moves(s, b, z, 'E2', '90', '2026-03-01T10:05:00Z', true)];
    const rig = make(masked);
    const { result, text } = await rig.call('flow_summary', WINDOW);
    expect(result.status).toBe('ok');
    expect(listOf(outputOf(result).fanIn).length).toBeGreaterThan(0);
    expect(listOf(outputOf(result).rapidMovement)).toEqual([]);
    expect(text).toContain('masked, unavailable or unreadable: 1 (exact)');
    const step = parseAuditDetail(rig.events[0]?.detail).step;
    expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'omittedAmounts', count: 1, quality: 'exact' }]));
    expect(text).not.toContain('90');
  });

  it('says it was stopped when a limit stops the fan run, with the library\'s prefixed code', async () => {
    const rig = make(flows, { settings: { limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxSteps: 2 }, maxWorkers: 1 } });
    const { result } = await rig.call('flow_summary', WINDOW);
    expect(['partial', 'refused']).toContain(result.status);
    if (result.status === 'partial') expect(listOf(result.omitted).map((entry) => String(entry.code)).some((code) => code.startsWith('fan-') || code.startsWith('rapid-movement-'))).toBe(true);
  });

  it('passes the policy check and the library\'s contract cases', async () => {
    const rig = make();
    expect(checkToolPolicy(policyToolOf('flow_summary', rig.tools.flow_summary), POLICY)).toMatchObject({ kind: 'analysis', ok: true, failures: [] });
    expect(await toolContractFailures(rig.tools.flow_summary.implementation, flowSummaryContractCases)).toEqual([]);
  });

  it('passes the library\'s behaviour cases, over its projection with the links given the projection\'s value role the host pins', async () => {
    const roled = (projection: Projection): Projection => ({ ...projection, edges: projection.edges.map((edge) => ({ ...edge, role: EDGE_ROLE })) });
    const failures = await flowSummaryBehaviourFailures({
      toolFor: (given) =>
        starterAnalysisTools({
          settings: { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: 1 },
          policy: { names: { maxElements: 'A', maxEdges: 'B', maxPathLength: 'C', maxCycles: 'D', maxSteps: 'E', deadlineMs: 'F', maxWorkers: 'G' }, maxWorkersCeiling: 8 },
          readInput: async () => ({ status: 'ok', projection: roled(await given.projection()), report: { identifierKeys: [], maskedValues: [], unavailableValues: [], omittedAmounts: [] }, retrieval: { references: 0, reads: 0, nodes: 0, edges: 0, unresolved: 0, leftOutForExport: false, unread: 0, failed: 0, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 } }),
          runner: given.runner,
          stageCoverage: () => ({ key: FLOW_SUMMARY_COVERAGE_KEY, publish: () => undefined }),
          roles: { actorRole: NODE_ROLES.actor, identifierRole: NODE_ROLES.identifier, linkRole: EDGE_ROLE },
          ...(given.signal === undefined ? {} : { signal: given.signal }),
          ...(given.clock === undefined ? {} : { clock: given.clock }),
        }).flow_summary.implementation,
    });
    expect(failures).toEqual([]);
  });
});

describe.each(SHAPES)('shared_identifiers, $name', (s) => {
  const holders = ['H1', 'H2', 'H3', 'H4'].map((id) => node(s.party, id));
  const [h1, h2, h3, h4] = holders as [GraphNode, GraphNode, GraphNode, GraphNode];
  const identifier = (type: string, id: string, value: string | undefined, masked = false) => node(type, id, value === undefined && !masked ? [] : [prop(s.number, masked ? undefined : value, 'text', masked)]);
  const uses = (holder: GraphNode, held: GraphNode, id: string) => link(s.plainRel, holder, held, id);

  it.each(['valueKey', 'actorRole', 'identifierRole', 'projection', 'query', 'limits'])('refuses a model that supplies %s, with no read', async (field) => {
    const rig = analysisRig({ nodes: holders, edges: [], roles: rolesOf(s) });
    expect((await rig.call('shared_identifiers', { basis: 'value', [field]: 'x' })).result).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(rig.reads).toHaveLength(0);
  });

  it('refuses a basis that is not one of the three', async () => {
    const rig = analysisRig({ nodes: holders, edges: [], roles: rolesOf(s) });
    expect((await rig.call('shared_identifiers', { basis: 'other' })).result).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(rig.reads).toHaveLength(0);
  });

  it('groups equal present values and never a masked one, showing only the present text', async () => {
    const i1 = identifier(s.ident, 'I1', '555019283746');
    const i2 = identifier(s.ident, 'I2', '555019283746');
    const m1 = identifier(s.ident, 'M1', undefined, true);
    const m2 = identifier(s.ident, 'M2', undefined, true);
    const rig = analysisRig({ nodes: [...holders, i1, i2, m1, m2], edges: [uses(h1, i1, 'E1'), uses(h2, i2, 'E2'), uses(h3, m1, 'E3'), uses(h4, m2, 'E4')], roles: rolesOf(s) });
    const { result, text } = await rig.call('shared_identifiers', { basis: 'value' });
    expect(result.status).toBe('ok');
    const groups = listOf(outputOf(result).groups);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ basis: 'value', value: '555019283746' });
    expect(JSON.stringify(groups)).not.toContain('M1');
    expect(outputOf(result).valueKeyConfigured).toBe(true);
    expect(text).toContain('identifier_value:class:phone');
    const step = parseAuditDetail(rig.events[0]?.detail).step;
    expect(rig.events).toHaveLength(1);
    expect(JSON.stringify(step)).not.toContain('555019283746');
  });

  it('holds two types of one class under one key and forms one group', async () => {
    const i1 = identifier(s.ident, 'I1', '555');
    const j1 = identifier(s.otherIdent, 'J1', '555');
    const roles = rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: 'cls' }, { entityType: s.otherIdent, valueProperty: s.number, valueClass: 'cls' }] });
    const rig = analysisRig({ nodes: [h1, h2, i1, j1], edges: [uses(h1, i1, 'E1'), uses(h2, j1, 'E2')], roles });
    const { result } = await rig.call('shared_identifiers', { basis: 'value' });
    expect(result.status).toBe('ok');
    expect(listOf(outputOf(result).groups)).toHaveLength(1);
    expect(rig.inputs[0]).toMatchObject({ report: { identifierKeys: [{ key: 'identifier_value:class:cls' }] } });
  });

  it('keeps types with no class apart, one run for each key, and never groups across them, even next to a type named like a class', async () => {
    const i1 = identifier(s.ident, 'I1', '555');
    const j1 = identifier(s.otherIdent, 'J1', '555');
    const roles = rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: s.otherIdent }, { entityType: s.otherIdent, valueProperty: s.number }] });
    const rig = analysisRig({ nodes: [h1, h2, i1, j1], edges: [uses(h1, i1, 'E1'), uses(h2, j1, 'E2')], roles });
    const { result, text } = await rig.call('shared_identifiers', { basis: 'value' });
    expect(result.status).toBe('ok');
    expect(listOf(outputOf(result).groups)).toEqual([]);
    expect(text).toContain(`identifier_value:type:${s.otherIdent}`);
    expect(text).toContain(`identifier_value:class:${s.otherIdent}`);
    expect(rig.events).toHaveLength(1);
  });

  it('reports only node groups when the mapping names no value property, and says no value was mapped', async () => {
    const i1 = identifier(s.ident, 'I1', undefined);
    const rig = analysisRig({ nodes: [h1, h2, i1], edges: [uses(h1, i1, 'E1'), uses(h2, i1, 'E2')], roles: rolesOf(s, { identifiers: [{ entityType: s.ident }] }) });
    const { result, text } = await rig.call('shared_identifiers', {});
    expect(result.status).toBe('ok');
    expect(outputOf(result).valueKeyConfigured).toBe(false);
    expect(listOf(outputOf(result).groups).map((group) => group.basis)).toEqual(['node']);
    expect(text).toContain('No identifier value was mapped');
  });

  it('lists the node groups once, when several keys are run', async () => {
    const i1 = identifier(s.ident, 'I1', '555');
    const j1 = identifier(s.otherIdent, 'J1', '777');
    const roles = rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number }, { entityType: s.otherIdent, valueProperty: s.number }] });
    const rig = analysisRig({ nodes: [h1, h2, i1, j1], edges: [uses(h1, i1, 'E1'), uses(h2, i1, 'E2'), uses(h1, j1, 'E3'), uses(h2, j1, 'E4')], roles });
    const { result } = await rig.call('shared_identifiers', { basis: 'both' });
    const groups = listOf(outputOf(result).groups);
    expect(groups.filter((group) => group.basis === 'node')).toHaveLength(2);
    expect(new Set(groups.map((group) => JSON.stringify(group))).size).toBe(groups.length);
  });

  it('does not start a run once the step\'s time is spent, and says partial with the code deadline', async () => {
    let now = 0;
    const i1 = identifier(s.ident, 'I1', '555');
    const j1 = identifier(s.otherIdent, 'J1', '555');
    const roles = rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number }, { entityType: s.otherIdent, valueProperty: s.number }] });
    const rig = analysisRig({ nodes: [h1, h2, i1, j1], edges: [uses(h1, i1, 'E1'), uses(h2, j1, 'E2')], roles, clock: () => ((now += 1) <= 2 ? 0 : ANALYSIS_LIMIT_DEFAULTS.deadlineMs) });
    const { result } = await rig.call('shared_identifiers', { basis: 'value' });
    expect(result.status).toBe('partial');
    expect(listOf(result.omitted).map((entry) => entry.code)).toContain('deadline');
    expect(listOf(result.citations).length).toBeGreaterThan(0);
  });

  it('starts no run when the step\'s time is spent before the first one, and says refused with the code deadline', async () => {
    let now = 0;
    const i1 = identifier(s.ident, 'I1', '555');
    const j1 = identifier(s.otherIdent, 'J1', '555');
    const roles = rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number }, { entityType: s.otherIdent, valueProperty: s.number }] });
    const runs: string[] = [];
    const runner = runnerFor({ limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: 1 });
    const rig = analysisRig({ nodes: [h1, h2, i1, j1], edges: [uses(h1, i1, 'E1'), uses(h2, j1, 'E2')], roles, runner: { run: async (request) => (runs.push(request.algorithm), runner.run(request)) }, clock: () => (now += ANALYSIS_LIMIT_DEFAULTS.deadlineMs) });
    const { result, text } = await rig.call('shared_identifiers', { basis: 'value' });
    expect(result).toEqual({ status: 'refused', code: 'deadline' });
    expect(runs).toEqual([]);
    expect(text).toMatch(/refused with the code deadline and gives no findings, which says nothing about what the input holds/);
    expect(text).not.toMatch(/\b0 findings\b|\b0 groups\b|no groups|none were found/);
    expect(text).not.toMatch(/compared|only the groups/);
    expect(text).toMatch(/holds 4 nodes and 2 links/);
    expect(parseAuditDetail(rig.events[0]?.detail).step).toMatchObject({ outcome: 'refused', codes: ['deadline'] });
  });

  it('says refused when every run refused, with the first run\'s code, and partial with the code when some stopped', async () => {
    const i1 = identifier(s.ident, 'I1', '555');
    const j1 = identifier(s.otherIdent, 'J1', '555');
    const roles = rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number }, { entityType: s.otherIdent, valueProperty: s.number }] });
    const rig = analysisRig({ nodes: [h1, h2, i1, j1], edges: [uses(h1, i1, 'E1'), uses(h2, j1, 'E2')], roles, settings: { limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxSteps: 1 }, maxWorkers: 1 } });
    const { result } = await rig.call('shared_identifiers', { basis: 'both' });
    expect(['refused', 'partial']).toContain(result.status);
    if (result.status === 'refused') expect(result.code).toBe('limit-steps');
    else expect(listOf(result.omitted).length).toBeGreaterThan(0);
  });

  it('counts an aggregate as the one link it stands for when the analysis needs no member of it, and never estimates a member', async () => {
    const i1 = identifier(s.ident, 'I1', '555');
    const aggregate: GraphEdge = { ...link(s.plainRel, h1, i1, 'X'), ref: { sourceId: 'src', aggregate: { type: s.plainRel, from: h1.ref, to: i1.ref } }, memberCount: { quality: 'exact', value: 3, scope: 'members' } };
    const rig = analysisRig({ nodes: [h1, h2, i1], edges: [aggregate, uses(h2, i1, 'E2')], roles: rolesOf(s) });
    const { result } = await rig.call('shared_identifiers', { basis: 'node' });
    expect(result.status).toBe('ok');
    const [group, ...rest] = listOf(outputOf(result).groups);
    expect(rest).toEqual([]);
    expect(group).toMatchObject({ basis: 'node' });
    expect(listOf(group?.actors).map((actor) => (actor as { stableId: string }).stableId).sort()).toEqual(['H1', 'H2']);
    expect(listOf(outputOf(result).skipped).filter((entry) => entry.code === 'member-data-unavailable')).toEqual([]);
  });

  it('leaves out an aggregate an analysis needs the members of, and counts it by the code member-data-unavailable', async () => {
    const i1 = identifier(s.ident, 'I1', '555');
    const aggregate: GraphEdge = { ...link(s.plainRel, h1, i1, 'X'), ref: { sourceId: 'src', aggregate: { type: s.plainRel, from: h1.ref, to: i1.ref } }, memberCount: { quality: 'exact', value: 3, scope: 'members' } };
    const rig = analysisRig({ nodes: [h1, h2, i1], edges: [aggregate, uses(h2, i1, 'E2')], roles: rolesOf(s) });
    const { result } = await rig.call('flow_summary', { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 60 });
    expect(result.status).toBe('partial');
    const unavailable = listOf(result.omitted).filter((entry) => String(entry.code).endsWith('member-data-unavailable'));
    expect(unavailable.length).toBeGreaterThan(0);
    for (const entry of unavailable) expect(entry.count).toMatchObject({ quality: 'exact', value: 1 });
  });

  it('passes the policy check and the library\'s contract cases', async () => {
    const rig = analysisRig({ nodes: holders, edges: [], roles: rolesOf(s) });
    expect(checkToolPolicy(policyToolOf('shared_identifiers', rig.tools.shared_identifiers), POLICY)).toMatchObject({ kind: 'analysis', ok: true, failures: [] });
    expect(await toolContractFailures(rig.tools.shared_identifiers.implementation, sharedIdentifiersContractCases)).toEqual([]);
  });
});
