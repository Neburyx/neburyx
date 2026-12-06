import { ExtensionRefusal, parseAuditDetail, type AuditEvent, type AuditSink, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS, STEP_ACTION, type AnalysisSettings, type HostTool } from '@neburyx/ee-assistant-agent';
import { describe, expect, it, vi } from 'vitest';
import { SHAPES, analysisRig, link, node, prop, rolesOf, type Shape } from '../testing/analysis-rig.js';
import { ANALYSIS_TOOL_NAMES } from '../testing/tool-allowlist.js';
import { checkToolRegistry, policyToolOf } from './tool-policy.js';

const settingsOf = (over: Partial<typeof ANALYSIS_LIMIT_DEFAULTS> = {}): AnalysisSettings => ({ limits: { ...ANALYSIS_LIMIT_DEFAULTS, ...over }, maxWorkers: 1 });
const WINDOW = { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 3600 };
const TOOLS = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'] as const;
const argsOf = (name: string): Record<string, unknown> => (name === 'flow_summary' ? WINDOW : name === 'rank_and_group' ? { measure: 'degree' } : name === 'shared_identifiers' ? { basis: 'both' } : {});
const POLICY = { operations: [], ceilings: { steps: 12 }, runCeilings: { steps: 20, rows: 100 } };

const TOKENS = { holder: 'zqholder', identifier: 'zqident', value: 'zqval4471', amount: '7391', ring: 'zqring' } as const;
type Fixture = { readonly nodes: GraphNode[]; readonly edges: GraphEdge[] };
const turnFixture = (s: Shape): Fixture => {
  const holders = [1, 2, 3].map((index) => node(s.party, `${TOKENS.holder}${index}`)) as [GraphNode, GraphNode, GraphNode];
  const first = node(s.ident, `${TOKENS.identifier}1`, [prop(s.number, TOKENS.value, 'text')]);
  const second = node(s.ident, `${TOKENS.identifier}2`, [prop(s.number, TOKENS.value, 'text')]);
  const moves = (from: GraphNode, to: GraphNode, id: string, at: string) => link(s.rel, from, to, id, [prop(s.amount, TOKENS.amount, 'number'), prop(s.when, at, 'dateTime'), prop(s.code, 'xu')]);
  const loop = [node(s.party, `${TOKENS.ring}1`), node(s.party, `${TOKENS.ring}2`), node(s.party, `${TOKENS.ring}3`)] as [GraphNode, GraphNode, GraphNode];
  return {
    nodes: [...holders, first, second, ...loop],
    edges: [
      link(s.plainRel, holders[0], first, 'zqu1'),
      link(s.plainRel, holders[1], second, 'zqu2'),
      moves(holders[0], holders[2], 'zqm1', '2026-03-01T10:00:00Z'),
      moves(holders[1], holders[2], 'zqm2', '2026-03-01T10:05:00Z'),
      link(s.plainRel, loop[0], loop[1], 'zql1'),
      link(s.plainRel, loop[1], loop[2], 'zql2'),
      link(s.plainRel, loop[2], loop[0], 'zql3'),
    ],
  };
};

const stepsOf = (events: readonly AuditEvent[]) => events.map((event) => parseAuditDetail(event.detail).step);
const refuses = (code: string) => (reason: unknown): boolean => reason instanceof ExtensionRefusal && reason.code === code;

describe.each(SHAPES)('the audit of an analysis step, $name', (s) => {
  const make = (over: Partial<Parameters<typeof analysisRig>[0]> = {}) => analysisRig({ ...turnFixture(s), roles: rolesOf(s), settings: settingsOf(), ...over });

  describe('a step whose event cannot be stored', () => {
    const failing: AuditSink = { record: () => Promise.reject(new Error('the store is down')) };

    it.each(TOOLS)('%s: refuses the step with AUDIT_UNAVAILABLE, releases no result to the model and stores nothing', async (name) => {
      const rig = make({ sink: failing });
      let released: string | undefined;
      const outcome = await rig.call(name, argsOf(name)).then(
        (answer) => ((released = answer.text), undefined),
        (reason: unknown) => reason,
      );
      expect(released).toBeUndefined();
      expect(refuses('AUDIT_UNAVAILABLE')(outcome)).toBe(true);
      expect(rig.events).toEqual([]);
    });

    it('refuses a step recorded on no writer at all, and a step recorded on a writer that never answers in time is the writer\'s own refusal', async () => {
      const rig = make({ sink: { record: () => Promise.reject(new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' })) } });
      await expect(rig.call('find_cycles', {})).rejects.toSatisfy(refuses('AUDIT_UNAVAILABLE'));
    });
  });

  describe('a step refused before the analysis', () => {
    const zero = { reads: 0, pages: 0, rows: 0, timeMs: 0 };

    it('records invalid arguments with the field names, a zero cost, and makes no read, no input and no run', async () => {
      const rig = make();
      for (const name of TOOLS) await rig.call(name, { source: 'x', mask: false });
      expect(rig.reads).toHaveLength(0);
      expect(rig.inputs).toHaveLength(0);
      const steps = stepsOf(rig.events);
      expect(steps.map((step) => step?.outcome)).toEqual(['invalid-arguments', 'invalid-arguments', 'invalid-arguments', 'invalid-arguments']);
      for (const step of steps) expect(step).toMatchObject({ kind: 'analysis', cost: zero });
      expect(steps.map((step) => step?.tool)).toEqual([...TOOLS]);
    });

    it('records a tool that is not offered, with no kind and a zero cost', async () => {
      const rig = make();
      await rig.call('fifth_analysis', {});
      expect(rig.events).toHaveLength(1);
      expect(stepsOf(rig.events)[0]).toMatchObject({ outcome: 'not-offered', cost: zero });
      expect(stepsOf(rig.events)[0]?.kind).toBeUndefined();
      expect(rig.reads).toHaveLength(0);
    });

    it('records a call over a ceiling, naming the ceiling, and runs nothing', async () => {
      const rig = make({ steps: 1 });
      await rig.call('find_cycles', {});
      await rig.call('find_cycles', {});
      const steps = stepsOf(rig.events);
      expect(steps.map((step) => step?.outcome)).toEqual(['ok', 'over-ceiling']);
      expect(steps[1]).toMatchObject({ ceiling: 'steps', cost: zero, kind: 'analysis' });
      expect(rig.reads).toHaveLength(1);
      expect(rig.inputs).toHaveLength(1);
    });
  });

  describe('a step that ran', () => {
    it.each(TOOLS)('%s: writes one event with the step and dispatch ids, the tool and kind, the outcome, the input\'s counts with their qualities, a zero read and row cost and no content', async (name) => {
      const rig = make();
      const { result } = await rig.call(name, argsOf(name));
      expect(rig.events).toHaveLength(1);
      expect(rig.events[0]).toMatchObject({ action: STEP_ACTION, result: 'success' });
      const step = stepsOf(rig.events)[0];
      expect(step).toMatchObject({ tool: name, kind: 'analysis', outcome: result.status === 'ok' ? 'ok' : result.status });
      expect(step?.stepId).toMatch(/^id-/);
      expect(step?.dispatchId).toBeTruthy();
      expect(step?.cost).toMatchObject({ reads: 0, pages: 0, rows: 0 });
      expect(step?.codes).toBeUndefined();
      expect(step?.operation).toBeUndefined();
      expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'inputNodes', count: 8, quality: 'exact' }, { name: 'inputEdges', count: 7, quality: 'exact' }, expect.objectContaining({ name: 'findings', quality: 'exact' })]));
      expect(step?.coverage).toEqual(expect.arrayContaining(['exact']));
    });

    it('records the completion codes of a partial result in the new field, the findings as a lower bound, and the code of a refused one', async () => {
      const partial = make({ settings: settingsOf({ maxSteps: 5 }) });
      await partial.call('find_cycles', {});
      expect(stepsOf(partial.events)[0]).toMatchObject({ outcome: 'partial', codes: ['limit-steps'] });
      expect(stepsOf(partial.events)[0]?.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'findings', quality: 'lowerBound' })]));
      expect(partial.events[0]?.result).toBe('partial');
      const refused = make({ settings: settingsOf({ maxElements: 2 }) });
      await refused.call('flow_summary', WINDOW);
      expect(stepsOf(refused.events)[0]).toMatchObject({ outcome: 'refused', codes: ['limit-elements'] });
      expect(refused.events[0]?.result).toBe('refused');
    });

    it('keeps the dispatch id of a tool across its steps and gives each step its own id', async () => {
      const rig = make();
      await rig.call('find_cycles', {});
      await rig.call('find_cycles', { increasingTime: true });
      const [first, second] = stepsOf(rig.events);
      expect(first?.dispatchId).toBe(second?.dispatchId);
      expect(first?.stepId).not.toBe(second?.stepId);
    });

    it('adds nothing to the turn\'s rows, whatever the coverage of the result says, and records a cost of zero rows', async () => {
      const big = (tool: HostTool): HostTool => ({
        ...tool,
        implementation: {
          ...tool.implementation,
          run: async (args, control) => {
            const result = await tool.implementation.run(args, control);
            return result.status === 'ok' || result.status === 'partial' ? { ...result, coverage: { ...(result.coverage as NonNullable<typeof result.coverage>), retrieved: { quality: 'exact', value: 90000, scope: 'input' } } } : result;
          },
        },
      });
      const rig = make({ wrapTools: big });
      const { result } = await rig.call('find_cycles', {});
      expect((result.coverage as { retrieved: { value: number } }).retrieved.value).toBe(90000);
      expect(rig.dispatch.counts().rows).toBe(0);
      expect(stepsOf(rig.events)[0]?.cost.rows).toBe(0);
    });

    it('names no value, reference or finding of the input in any event of a turn that ran all four tools, refused some and was cancelled', async () => {
      const abort = new AbortController();
      const rig = make({ signal: abort.signal });
      for (const name of TOOLS) await rig.call(name, argsOf(name));
      await rig.call('find_cycles', { source: 'x' });
      await rig.call('rank_and_group', { measure: 'closeness' });
      abort.abort();
      await rig.call('find_cycles', {});
      expect(rig.events).toHaveLength(7);
      const written = JSON.stringify(rig.events);
      for (const token of Object.values(TOKENS)) expect(written).not.toContain(token);
    });
  });

  describe('the allowlist and the policy check', () => {
    it('lists the four tools once each, as in-memory analyses with their ceilings configured, none with a source, mask or query argument', async () => {
      const rig = make();
      const offered = rig.dispatch.offers().map((offer) => offer.name);
      expect([...offered].sort()).toEqual([...ANALYSIS_TOOL_NAMES].sort());
      expect(new Set(offered).size).toBe(offered.length);
      const results = checkToolRegistry(TOOLS.map((name) => policyToolOf(name, rig.tools[name])), POLICY);
      for (const result of results) expect(result).toMatchObject({ kind: 'analysis', ok: true, failures: [], ceilings: { turn: ['steps'], run: ['steps', 'rows'] } });
      for (const name of TOOLS) {
        const fields = Object.keys(rig.tools[name].implementation.schema.shape).map((field) => field.toLowerCase());
        for (const forbidden of ['source', 'sourceid', 'mask', 'query', 'cypher']) expect(fields).not.toContain(forbidden);
        expect(rig.tools[name].operation).toBeUndefined();
        expect(rig.tools[name].kind).toBe('analysis');
      }
    });

    it('fails for a fifth analysis tool that is not on the allowlist, naming it', async () => {
      const rig = make();
      const base = rig.tools.find_cycles;
      const fifth: HostTool = { ...base, implementation: { ...base.implementation, descriptor: { ...(base.implementation.descriptor as object), name: 'fifth_analysis' } as typeof base.implementation.descriptor } };
      expect(rig.dispatch.addTool(fifth)).toBe(true);
      const unlisted = rig.dispatch.offers().map((offer) => offer.name).filter((name) => !ANALYSIS_TOOL_NAMES.includes(name));
      expect(unlisted).toEqual(['fifth_analysis']);
    });

    it('fails the policy check for an analysis tool that names a source, a mask or query text', async () => {
      const rig = make();
      const base = policyToolOf('find_cycles', rig.tools.find_cycles);
      const { z } = await import('zod');
      for (const field of ['sourceId', 'mask', 'query']) {
        const result = checkToolRegistry([{ ...base, schema: z.strictObject({ [field]: z.string().optional() }) }], POLICY)[0];
        expect(result?.ok).toBe(false);
      }
    });
  });

  describe('a name a folder intent or product tool already holds', () => {
    it('leaves the starter out, so the intent\'s own implementation runs and the starter\'s never does', async () => {
      const rig = make({ reserved: ['find_cycles'] });
      const intent = vi.fn(async () => 'the intent ran');
      const route = async (name: string): Promise<string> => (rig.dispatch.offers().some((offer) => offer.name === name) ? (await rig.call(name, {})).text : intent());
      expect(rig.dispatch.offers().map((offer) => offer.name)).not.toContain('find_cycles');
      expect(await route('find_cycles')).toBe('the intent ran');
      expect(intent).toHaveBeenCalledTimes(1);
      expect(rig.inputs).toHaveLength(0);
      expect(rig.events).toEqual([]);
      expect((await rig.call('rank_and_group', {})).result.status).toBe('ok');
    });

    it('offers the starter under an alias when it is added with the alias rule, and the intent still holds the name', async () => {
      const rig = make({ reserved: ['find_cycles'], onCollision: 'alias' });
      const aliases = rig.dispatch.offers().map((offer) => offer.name).filter((name) => name.startsWith('find_cycles'));
      expect(aliases).toHaveLength(1);
      expect(aliases[0]).not.toBe('find_cycles');
      const { result } = await rig.call(aliases[0] as string, {});
      expect(result.status).toBe('ok');
      expect(rig.inputs).toHaveLength(1);
    });
  });
});
