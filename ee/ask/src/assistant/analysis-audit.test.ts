import { ExtensionRefusal, parseAuditDetail, type AuditEvent, type AuditSink, type GraphEdge, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS, STEP_ACTION, type AnalysisSettings, type HostTool } from '@neburyx/ee-assistant-agent';
import { describe, expect, it, vi } from 'vitest';
import { SHAPES, analysisRig, link, node, prop, rolesOf, type Shape } from '../testing/analysis-rig.js';
import { ANALYSIS_TOOL_NAMES } from '../testing/tool-allowlist.js';
import { checkToolRegistry, policyToolOf } from './tool-policy.js';

class AppError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const settingsOf = (over: Partial<typeof ANALYSIS_LIMIT_DEFAULTS> = {}): AnalysisSettings => ({ limits: { ...ANALYSIS_LIMIT_DEFAULTS, ...over }, maxWorkers: 1 });
const WINDOW = { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 3600 };
const TOOLS = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'] as const;
const argsOf = (name: string): Record<string, unknown> => (name === 'flow_summary' ? WINDOW : name === 'rank_and_group' ? { measure: 'degree' } : name === 'shared_identifiers' ? { basis: 'both' } : {});
const POLICY = { operations: [], ceilings: { steps: 12 }, runCeilings: { steps: 20, rows: 100 } };

const TOKENS = { holder: 'zqholder', identifier: 'zqident', value: 'zqval4471', amount: '739184265137', ring: 'zqring' } as const;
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

const reading = (nodes: GraphNode[] = [], extra: Partial<SummaryReading> = {}): SummaryReading => ({ nodes, edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'page' }, uncounted: 0, ...extra });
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

    const slow: AuditSink = { record: () => new Promise((_resolve, reject) => setTimeout(() => reject(new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' })), 20)) };
    const unpublished: [string, Partial<Parameters<typeof analysisRig>[0]>][] = [
      ['a writer that rejects', { sink: failing }],
      ['no writer at all', { noWriter: true }],
      ['a writer that times out', { sink: slow }],
    ];

    it.each(unpublished)('%s: the coverage store holds nothing and the model reads nothing', async (_name, over) => {
      const rig = make(over);
      await expect(rig.call('rank_and_group', {})).rejects.toSatisfy(refuses('AUDIT_UNAVAILABLE'));
      expect(rig.coverage.records()).toEqual([]);
      expect(rig.events).toEqual([]);
    });

    it.each(TOOLS)('%s: a tool result the kit refuses as invalid leaves the coverage store without its key, gives the model no sentence or scope taken from the rejected result, and records the step as failed with the validation code', async (name) => {
      const broken = (tool: HostTool): HostTool => ({ ...tool, implementation: { ...tool.implementation, run: async (args, control) => ({ ...(await tool.implementation.run(args, control)), output: { not: 'the output of the tool' } }) } });
      const rig = make({ wrapTools: broken });
      const { result, text } = await rig.call(name, argsOf(name));
      expect(result).toEqual({ status: 'failed', code: 'output-mismatch' });
      expect(rig.coverage.records()).toEqual([]);
      expect(text).toContain('holds 8 nodes and 7 links.');
      for (const taken of ['findings', 'stopped early', 'cut for display', 'Values were compared', 'No identifier value', 'Link values that were']) expect(text).not.toContain(taken);
      const step = stepsOf(rig.events)[0];
      expect(step).toMatchObject({ outcome: 'failed', codes: ['output-mismatch'] });
      const named = (step?.parameters ?? []).map((parameter) => parameter.name);
      for (const scope of ['identifierKeys', 'classScopedKeys', 'typeScopedKeys', 'findings']) expect(named).not.toContain(scope);
      expect(JSON.stringify(rig.events)).not.toContain(s.number);
    });

    it.each(TOOLS)('%s: a malformed result envelope is refused by the kit as invalid-result, with nothing derived from it kept, and the step records invalid-result', async (name) => {
      const malformed = (tool: HostTool): HostTool => ({ ...tool, implementation: { ...tool.implementation, run: async (args, control) => ({ ...(await tool.implementation.run(args, control)), status: 'maybe' }) as never } });
      const rig = make({ wrapTools: malformed });
      const { result, text } = await rig.call(name, argsOf(name));
      expect(result).toEqual({ status: 'failed', code: 'invalid-result' });
      expect(rig.coverage.records()).toEqual([]);
      expect(text).toContain('holds 8 nodes and 7 links.');
      for (const taken of ['findings', 'stopped early', 'cut for display', 'Values were compared', 'No identifier value', 'Link values that were', 'coverage']) expect(text).not.toContain(taken);
      const step = stepsOf(rig.events)[0];
      expect(step).toMatchObject({ outcome: 'failed', codes: ['invalid-result'] });
      const named = (step?.parameters ?? []).map((parameter) => parameter.name);
      for (const scope of ['identifierKeys', 'classScopedKeys', 'typeScopedKeys', 'findings']) expect(named).not.toContain(scope);
    });

    it('the same step with a working writer keeps exactly one coverage record under the key the model read', async () => {
      const rig = make();
      const { result } = await rig.call('rank_and_group', {});
      const keys = (result.citations as { kind: string; key?: string }[]).filter((citation) => citation.kind === 'coverage').map((citation) => citation.key);
      expect(keys).toHaveLength(1);
      expect(rig.coverage.records().map((record) => record.key)).toEqual(keys);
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

describe.each(SHAPES)('the sentences of concurrent steps, $name', (s) => {
  const small = (count: number): Fixture => {
    const ring = Array.from({ length: count }, (_, index) => node(s.party, `zqs${index}`));
    return { nodes: ring, edges: ring.map((from, index) => link(s.plainRel, from, ring[(index + 1) % count] as GraphNode, `zqe${index}`)) };
  };
  const inputOf = (fixture: Fixture) => analysisRig({ ...fixture, roles: rolesOf(s), settings: settingsOf() }).input();

  it('gives each call the size of its own input when two calls with the same arguments overlap, whatever tool is asked', async () => {
    const [few, many] = [await inputOf(small(3)), await inputOf(small(7))];
    const rig = analysisRig({ ...small(3), roles: rolesOf(s), settings: settingsOf(), presets: [few, many] });
    const [first, second] = await Promise.all([rig.call('find_cycles', {}), rig.call('find_cycles', {})]);
    expect(first.text).toContain('holds 3 nodes and 3 links');
    expect(second.text).toContain('holds 7 nodes and 7 links');
    expect(first.text).not.toContain('7 nodes');
    expect(second.text).not.toContain('3 nodes');
  });

  it('leaves the other call its sentence when one of the two fails to store its event', async () => {
    const [few, many] = [await inputOf(small(3)), await inputOf(small(7))];
    const events: AuditEvent[] = [];
    let writes = 0;
    const sink: AuditSink = { record: async (event) => (writes += 1) === 1 ? Promise.reject(new Error('down')) : void events.push(event) };
    const rig = analysisRig({ ...small(3), roles: rolesOf(s), settings: settingsOf(), presets: [few, many], sink });
    const outcomes = await Promise.allSettled([rig.call('find_cycles', {}), rig.call('find_cycles', {})]);
    const kept = outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' ? [outcome.value.text] : []));
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toContain('holds 7 nodes and 7 links');
    expect(kept[0]).not.toContain('3 nodes');
    expect(events).toHaveLength(1);
  });
});

describe.each(SHAPES)('an analysis step that ends before its result, $name', (s) => {
  const make = (over: Partial<Parameters<typeof analysisRig>[0]> = {}) => analysisRig({ ...turnFixture(s), roles: rolesOf(s), settings: settingsOf(), ...over });
  const zero = { reads: 0, pages: 0, rows: 0 };

  it('writes one denied event for a source the person may not read, and lets the refusal out', async () => {
    const rig = make({ reader: () => Promise.reject(new ExtensionRefusal({ code: 'NOT_FOUND' })) });
    await expect(rig.call('find_cycles', {})).rejects.toSatisfy(refuses('NOT_FOUND'));
    expect(rig.events).toHaveLength(1);
    expect(stepsOf(rig.events)[0]).toMatchObject({ tool: 'find_cycles', kind: 'analysis', outcome: 'denied', cost: expect.objectContaining(zero) });
    expect(rig.coverage.records()).toEqual([]);
  });

  it('writes one denied event for the gate\'s own refusal of a source the person may not read, as it does for the extension\'s', async () => {
    const rig = make({ reader: () => Promise.reject(new AppError('NOT_FOUND')) });
    await expect(rig.call('find_cycles', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(rig.events).toHaveLength(1);
    expect(stepsOf(rig.events)[0]).toMatchObject({ tool: 'find_cycles', outcome: 'denied', cost: expect.objectContaining(zero) });
    expect(stepsOf(rig.events)[0]?.codes).toBeUndefined();
  });

  it('keeps the audit failure of the gate as the answer, and writes no event, when the request is cancelled at the same moment', async () => {
    const abort = new AbortController();
    const rig = make({ signal: abort.signal, reader: () => (abort.abort(), Promise.reject(new AppError('AUDIT_UNAVAILABLE'))) });
    await expect(rig.call('find_cycles', {})).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(rig.events).toEqual([]);
    const second = new AbortController();
    const shared = make({ signal: second.signal, reader: () => (second.abort(), Promise.reject(new AppError('AUDIT_UNAVAILABLE'))), sink: { record: () => Promise.reject(new Error('down')) } });
    await expect(shared.call('shared_identifiers', {})).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(shared.events).toEqual([]);
  });

  it('writes one cancelled event with the code cancelled when the request is cancelled during the read, and answers the model with the tool\'s refusal', async () => {
    const abort = new AbortController();
    const rig = make({ signal: abort.signal, reader: () => (abort.abort(), Promise.reject(new Error('stopped'))) });
    const { result } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'refused', code: 'cancelled' });
    expect(rig.events).toHaveLength(1);
    expect(stepsOf(rig.events)[0]).toMatchObject({ outcome: 'cancelled', codes: ['cancelled'] });
  });

  it('writes one failed event with the code unexpected-error when the runner fails, and keeps no message in it', async () => {
    const rig = make({ runner: { run: () => Promise.reject(new Error('runner broke zqsecret')) } });
    await expect(rig.call('find_cycles', {})).rejects.toThrow('runner broke zqsecret');
    expect(rig.events).toHaveLength(1);
    expect(stepsOf(rig.events)[0]).toMatchObject({ outcome: 'failed', codes: ['unexpected-error'] });
    expect(JSON.stringify(rig.events)).not.toContain('zqsecret');
  });

  it('keeps the audit failure of the writer as the error when the failed step cannot be recorded either', async () => {
    const rig = make({ runner: { run: () => Promise.reject(new Error('runner broke')) }, sink: { record: () => Promise.reject(new Error('down')) } });
    await expect(rig.call('find_cycles', {})).rejects.toSatisfy(refuses('AUDIT_UNAVAILABLE'));
  });

  it.each([
    ['a reader that fails', { reader: () => Promise.reject(new Error('read broke')) }, 'unexpected-error'],
    ['a request with no investigation reader', { noReader: true }, 'not-readable'],
    ['a view with a key of none of the four forms', { viewKeys: ['not a key'] }, 'view-keys'],
  ] as const)('records the code of the input adapter for %s: %s', async (_name, over, code) => {
    const rig = make(over);
    const { result } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'failed', code });
    expect(stepsOf(rig.events)[0]).toMatchObject({ outcome: 'failed', codes: [code] });
  });

  it('records an exhausted read budget before the first call as a refused budget stop and not as an empty input', async () => {
    const rig = make({ reader: () => reading() });
    for (let spent = 0; spent < 400; spent += 1) rig.dispatch.admitRead();
    const { result, text } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'refused', code: 'budget' });
    expect(text).toContain('read limit was reached before any of the input was read');
    expect(text).not.toContain('input was empty');
    expect(stepsOf(rig.events)[0]).toMatchObject({ outcome: 'refused', codes: ['budget'] });
    expect(rig.reads).toHaveLength(0);
  });

  it('carries the coverage and the counts of the chunks read before a failed one into the sentence and the event', async () => {
    const entities = Array.from({ length: 250 }, (_, index) => node(s.party, `zqc${index}`));
    const joined = link(s.plainRel, entities[0] as GraphNode, entities[1] as GraphNode, 'zqclink');
    let calls = 0;
    const rig = analysisRig({
      nodes: entities,
      edges: [joined],
      roles: rolesOf(s),
      reader: (refs) => {
        if ((calls += 1) === 2) throw new Error('second chunk broke zqsecret');
        return reading(refs.entities.map((ref) => node(ref.entityType, ref.stableId)), { edges: [joined], notRetrieved: { quality: 'exact', value: 4, scope: 'page' }, uncounted: 2, unresolved: 1 });
      },
    });
    const { result, text } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'failed', code: 'unexpected-error' });
    expect(text).toContain('could not be read, so no analysis was started');
    expect(text).toContain('was 4 (lowerBound), never none, and 2 elements could not be counted');
    expect(text).toContain('50 references were not asked for');
    expect(text).toContain('100 references were asked for in a call that failed or was stopped and returned no elements to the analysis');
    expect(text).not.toContain('none of them was read');
    expect(text).toContain('100 nodes and 1 links were returned before the failure');
    expect(text).not.toContain('zqsecret');
    const step = stepsOf(rig.events)[0];
    expect(step).toMatchObject({ outcome: 'failed', codes: ['unexpected-error'], coverage: expect.arrayContaining(['lowerBound']) });
    expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'readNodes', count: 100, quality: 'exact' }, { name: 'readEdges', count: 1, quality: 'exact' }, { name: 'inputReads', count: 2, quality: 'exact' }, { name: 'unreadReferences', count: 50, quality: 'exact' }, { name: 'failedReferences', count: 100, quality: 'exact' }, { name: 'uncountedElements', count: 2, quality: 'exact' }, { name: 'notRetrievedElements', count: 4, quality: 'lowerBound' }]));
  });

  it('says the input could not be prepared, and keeps the counts that were returned, when every read succeeded and the projection rejected the input', async () => {
    const entities = Array.from({ length: 3 }, (_, index) => node(s.party, `zqp${index}`));
    const joined = link(s.plainRel, entities[0] as GraphNode, entities[1] as GraphNode, 'zqplink');
    const rig = analysisRig({
      nodes: entities,
      edges: [joined],
      roles: rolesOf(s),
      reader: (refs) => reading(refs.entities.map((ref) => node(ref.entityType, ref.stableId)), { edges: [joined], notRetrieved: { quality: 'exact', value: -1, scope: 'page' } }),
    });
    const { result, text } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'failed', code: 'unexpected-error' });
    expect(text).toContain('The input was read but could not be prepared for analysis, so no analysis was started. 3 nodes and 1 links were returned.');
    expect(text).not.toContain('returned no elements to the analysis');
    expect(text).not.toContain('could not be read');
    expect(stepsOf(rig.events)[0]).toMatchObject({ outcome: 'failed', codes: ['unexpected-error'] });
  });

  it('returns the budget stop, not an empty input, when no chunk resolved an element and a later chunk is refused by the read limit, and names the ceiling in the event', async () => {
    const rig = analysisRig({ nodes: Array.from({ length: 101 }, (_, index) => node(s.party, `zqb${index}`)), edges: [], roles: rolesOf(s), settings: settingsOf(), runCeilings: { reads: 1 }, reader: (refs) => reading([], { unresolved: refs.entities.length }) });
    const { result, text } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'refused', code: 'budget' });
    expect(rig.reads).toHaveLength(1);
    expect(text).toContain('read limit was reached after 1 reads that returned no element');
    expect(text).toContain('1 references were not asked for');
    expect(text).not.toContain('input was empty');
    const step = stepsOf(rig.events)[0];
    expect(step).toMatchObject({ outcome: 'refused', codes: ['budget'] });
    expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'budgetDimension', names: ['reads'] }, { name: 'inputReads', count: 1, quality: 'exact' }, { name: 'unreadReferences', count: 1, quality: 'exact' }]));
  });

  it('keeps the known counts and the number of reads when the request is cancelled during a later read, and the step is still recorded as cancelled', async () => {
    const abort = new AbortController();
    const entities = Array.from({ length: 250 }, (_, index) => node(s.party, `zqk${index}`));
    let calls = 0;
    const rig = analysisRig({
      nodes: entities,
      edges: [],
      roles: rolesOf(s),
      settings: settingsOf(),
      signal: abort.signal,
      reader: (refs) => {
        if ((calls += 1) === 2) {
          abort.abort();
          throw new Error('stopped');
        }
        return reading([], { unresolved: refs.entities.length, uncounted: 2 });
      },
    });
    const { result, text } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'refused', code: 'cancelled' });
    expect(text).toContain('The turn stopped while the input was being read');
    expect(text).toContain('50 references were not asked for');
    expect(text).toContain('100 references were asked for in a call that failed or was stopped and returned no elements to the analysis');
    const step = stepsOf(rig.events)[0];
    expect(step).toMatchObject({ outcome: 'cancelled', codes: ['cancelled'] });
    expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'inputReads', count: 2, quality: 'exact' }, { name: 'unreadReferences', count: 50, quality: 'exact' }, { name: 'failedReferences', count: 100, quality: 'exact' }, { name: 'unresolvedReferences', count: 100, quality: 'exact' }]));
  });

  it('states the nodes and links returned before the stop when the request is cancelled in a later read, and the sentence and the step event agree', async () => {
    const abort = new AbortController();
    const entities = Array.from({ length: 250 }, (_, index) => node(s.party, `zqj${index}`));
    const joined = link(s.plainRel, entities[0] as GraphNode, entities[1] as GraphNode, 'zqjlink');
    let calls = 0;
    const rig = analysisRig({
      nodes: entities,
      edges: [joined],
      roles: rolesOf(s),
      settings: settingsOf(),
      signal: abort.signal,
      reader: (refs) => {
        if ((calls += 1) === 2) {
          abort.abort();
          throw new Error('stopped');
        }
        return reading(entities.filter((entity) => refs.entities.some((ref) => ref.stableId === entity.ref.stableId)), { edges: [joined] });
      },
    });
    const { result, text } = await rig.call('find_cycles', {});
    expect(result).toEqual({ status: 'refused', code: 'cancelled' });
    expect(text).toContain('100 nodes and 1 links were returned before the stop');
    expect(text).toContain('the read that was stopped returned no elements to the analysis');
    expect(text).not.toContain('nothing was read');
    const step = stepsOf(rig.events)[0];
    expect(step).toMatchObject({ outcome: 'cancelled', codes: ['cancelled'] });
    expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'readNodes', count: 100, quality: 'exact' }, { name: 'readEdges', count: 1, quality: 'exact' }, { name: 'failedReferences', count: 100, quality: 'exact' }]));
  });

  it('names an unknown count of what was not retrieved in the sentence and the event when a link came back apart from an end of it', async () => {
    const left = node(s.party, 'zqleft');
    const right = node(s.party, 'zqright');
    const joined = link(s.plainRel, left, right, 'zqlink');
    let calls = 0;
    const filler = Array.from({ length: 99 }, (_, index) => node(s.party, `zqf${index}`));
    const rig = analysisRig({
      nodes: [...filler, left, right],
      edges: [joined],
      roles: rolesOf(s),
      viewKeys: [...filler, left, right].map((entity) => JSON.stringify(['node', 'src', entity.ref.entityType, entity.ref.stableId])),
      reader: (refs) => (++calls === 1 ? reading([...filler, left].filter((entity) => refs.entities.some((ref) => ref.stableId === entity.ref.stableId)), { notRetrieved: { quality: 'exact', value: 0, scope: 'page' } }) : reading([right], { edges: [joined], notRetrieved: { quality: 'exact', value: 1, scope: 'page' } })),
    });
    rig.record.add({ entities: [], edges: [{ sourceId: 'src', type: s.plainRel, from: s.party, to: s.party, stableId: 'zqlink' }], aggregates: [], derived: [] });
    const { result } = await rig.call('find_cycles', {});
    expect(result.status).toBe('ok');
    const input = rig.inputs[0];
    expect(input?.retrieval).toMatchObject({ reads: 2, notRetrieved: { quality: 'unknown' } });
    expect(stepsOf(rig.events)[0]?.coverage).toEqual(expect.arrayContaining(['unknown']));
  });

  it('records the references the reads left out beside the input counts', async () => {
    const rig = make({ reader: (refs) => reading(refs.entities.slice(0, 2).map((ref) => node(ref.entityType, ref.stableId)), { unresolved: 2 }) });
    const { text } = await rig.call('find_cycles', {});
    expect(text).toContain('references did not resolve');
    expect(stepsOf(rig.events)[0]?.parameters).toEqual(expect.arrayContaining([{ name: 'unresolvedReferences', count: 2, quality: 'exact' }, { name: 'readNodes', count: 2, quality: 'exact' }, expect.objectContaining({ name: 'inputReads', quality: 'exact' })]));
  });
});

describe.each(SHAPES)('the scopes of the identifier keys in the event of shared_identifiers, $name', (s) => {
  const roles = (types: number) => ({ ...rolesOf(s), identifiers: Array.from({ length: types }, (_, index) => ({ entityType: `${s.ident}${index}`, valueProperty: s.number })) });
  const fixture = (types: number): Fixture => {
    const holder = node(s.party, 'zqh1');
    const identifiers = Array.from({ length: types }, (_, index) => node(`${s.ident}${index}`, `zqi${index}`, [prop(s.number, `zqv${index}`, 'text')]));
    return { nodes: [holder, ...identifiers], edges: identifiers.map((identifier, index) => link(s.plainRel, holder, identifier, `zqk${index}`)) };
  };
  const named = (step: ReturnType<typeof stepsOf>[number], name: string) => step?.parameters?.find((parameter) => parameter.name === name);

  it('lists every key of a scope while there are at most 32, and counts none as not listed', async () => {
    const rig = analysisRig({ ...fixture(32), roles: roles(32), settings: settingsOf() });
    const { text } = await rig.call('shared_identifiers', { basis: 'both' });
    const step = stepsOf(rig.events)[0];
    expect(named(step, 'typeScopedKeys')?.names).toHaveLength(32);
    expect(named(step, 'identifierKeys')?.names).toHaveLength(32);
    expect(named(step, 'typeScopedKeysNotListed')).toBeUndefined();
    expect(text).toContain('one entity type');
  });

  it('keeps the scope of every key with 33 type-scoped keys: 32 are listed and the one more is counted, labelled exact, under the list it belongs to', async () => {
    const rig = analysisRig({ ...fixture(33), roles: roles(33), settings: settingsOf() });
    const { text } = await rig.call('shared_identifiers', { basis: 'both' });
    const step = stepsOf(rig.events)[0];
    expect(named(step, 'typeScopedKeys')?.names).toHaveLength(32);
    expect(named(step, 'typeScopedKeysNotListed')).toEqual({ name: 'typeScopedKeysNotListed', count: 1, quality: 'exact' });
    expect(named(step, 'identifierKeysNotListed')).toEqual({ name: 'identifierKeysNotListed', count: 1, quality: 'exact' });
    expect(named(step, 'classScopedKeys')).toBeUndefined();
    expect(named(step, 'classScopedKeysNotListed')).toBeUndefined();
    expect((text.match(/one entity type/g) ?? []).length).toBe(33);
  });
});
