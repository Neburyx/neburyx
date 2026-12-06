import { ExtensionRefusal, parseAuditDetail, readViewKeys } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { authorizeStepElements, stepReferences, type HostTool, type StepReferences } from './host-dispatch.js';
import { viewKeysOf } from './read-record.js';
import { SOURCE, hostRig, itemsSpec, node, reading } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const key = (id: string): string => JSON.stringify(['node', SOURCE, 'Item', id]);

function referringTool(seen: (StepReferences | undefined)[], silent: boolean, translate?: (name: string) => string | undefined): HostTool {
  return {
    kind: 'analysis',
    references: { argument: 'keys', ...(silent ? { silent: true } : {}), ...(translate === undefined ? {} : { translate }) },
    implementation: {
      descriptor: { name: 'refer', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 100 } }, required: ['keys'], additionalProperties: false }, outputSchema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false } },
      description: 'Counts the keys that resolved.',
      schema: z.strictObject({ keys: z.array(z.string().min(1)).max(100) }),
      run: async (args) => {
        seen.push(stepReferences());
        return { status: 'ok', output: { count: Array.isArray(args.keys) ? args.keys.length : 0 }, citations: [{ kind: 'element', ref: { sourceId: SOURCE, entityType: 'Item', stableId: 'a-1' } }] };
      },
    },
  };
}

describe('the references a step resolved, for the tool of that step', () => {
  it('hands the tool the keys it was asked about and what the gate returned for each that resolved, and nothing outside a step', async () => {
    const seen: (StepReferences | undefined)[] = [];
    const { dispatch } = hostRig({ reading: () => reading([node('a-1')]) });
    dispatch.addTool(referringTool(seen, false));
    const text = await dispatch.dispatch({ callId: 'c-1', name: 'refer', args: { keys: [key('a-1'), key('gone'), key('a-1')] } }, control());
    expect(JSON.parse(text.split('\n')[0] ?? '').output).toEqual({ count: 1 });
    expect(text).toContain('Not resolved: 1');
    expect(seen[0]?.requested).toEqual([key('a-1'), key('gone')]);
    expect(seen[0]?.resolved.map((entry) => [entry.key, entry.kind, entry.node?.ref.stableId])).toEqual([[key('a-1'), 'entity', 'a-1']]);
    expect(stepReferences()).toBeUndefined();
  });

  it('leaves the notes of what did not resolve out of the text when the tool says silent', async () => {
    const seen: (StepReferences | undefined)[] = [];
    const { dispatch } = hostRig({ reading: () => reading([node('a-1')]) });
    dispatch.addTool(referringTool(seen, true));
    const text = await dispatch.dispatch({ callId: 'c-1', name: 'refer', args: { keys: [key('a-1'), key('gone')] } }, control());
    expect(text).not.toContain('Not resolved');
    expect(seen[0]?.requested).toHaveLength(2);
  });

  it('resolves a name the tool turns into a view key, and refuses a name it does not hold exactly as any other key', async () => {
    const tokens = new Map([['n1', key('a-1')]]);
    const run = async (names: string[]) => {
      const seen: (StepReferences | undefined)[] = [];
      const { dispatch } = hostRig({ reading: () => reading([node('a-1')]) });
      dispatch.addTool(referringTool(seen, true, (name) => tokens.get(name)));
      const text = await dispatch.dispatch({ callId: 'c-1', name: 'refer', args: { keys: names } }, control());
      return { text, seen };
    };
    const named = await run(['n1']);
    expect(JSON.parse(named.text.split('\n')[0] ?? '').output).toEqual({ count: 1 });
    expect(named.seen[0]?.requested).toEqual([key('a-1')]);
    // a key of another turn or of a relationship (nothing held), a stable ID and a label resolve to nothing
    for (const other of ['n7', 'e1', 'a-1', 'Item a-1']) expect((await run([other])).text, other).toContain('references-not-resolved');
    // a call that names one held name and others it does not hold: the others come back as references of their own, one for each distinct name and none empty
    const mixed = await run(['n1', 'n7', 'e1', 'n7']);
    expect(JSON.parse(mixed.text.split('\n')[0] ?? '').output).toEqual({ count: 1 });
    expect(mixed.seen[0]?.requested).toEqual([key('a-1'), JSON.stringify(['unresolved', 1]), JSON.stringify(['unresolved', 2])]);
    // with a translation, the raw view key is no name the model was given, so it is refused as well
    expect((await run([key('a-1')])).text).toContain('references-not-resolved');
  });
});

describe('the references a step entry names', () => {
  const ids = (...names: string[]) => names.map((id) => ({ sourceId: SOURCE, entityType: 'Item', stableId: id }));
  /** The rig's read, whose result also cites the elements the wrapper adds and, when asked, is partial. */
  const citing = (extra: readonly string[], partial = false) => hostRig({}, {}, 'ok', {
    spec: itemsSpec,
    wrap: (inner) => ({
      ...inner,
      run: async (args, ...rest) => {
        const result = await inner.run(args, ...rest);
        if (result.status !== 'ok' && result.status !== 'partial') return result;
        const citations = [...result.citations, ...ids(...extra).map((ref) => ({ kind: 'element' as const, ref }))];
        return partial ? { ...result, status: 'partial', citations, omitted: [{ code: 'more-available' }] } : { ...result, citations };
      },
    }),
  });

  it('names the elements a read cites that the gate returned to it, each once, for an ok and a partial result', async () => {
    for (const partial of [false, true]) {
      const { dispatch } = citing(['a-1'], partial);
      const ran = await dispatch.run({ callId: 'c-1', name: 'get_elements', args: { entities: ids('a-1', 'a-2') } }, control());
      expect(ran.outcome).toBe(partial ? 'partial' : 'ok');
      expect(ran.entry.references).toEqual([key('a-1'), key('a-2')]);
    }
  });

  it('leaves out a well-formed citation of an element the gate did not return in this step', async () => {
    const { dispatch } = citing(['x-9']);
    const ran = await dispatch.run({ callId: 'c-1', name: 'get_elements', args: { entities: ids('a-1') } }, control());
    expect(ran.entry.references).toEqual([key('a-1')]);
  });

  it('names a supplied input the gate resolved once, even when the step also cites it, and leaves out a supplied key the gate did not resolve', async () => {
    const { dispatch } = hostRig({ reading: () => reading([node('a-1')]) });
    dispatch.addTool({ ...referringTool([], true), kind: 'read', rowsAtMost: () => 1 });
    const ran = await dispatch.run({ callId: 'c-1', name: 'refer', args: { keys: [key('a-1'), key('gone')] } }, control());
    expect(ran.entry.references).toEqual([key('a-1')]);
  });

  it('names for an analysis every element its input reads returned in this step, and nothing it only cites', async () => {
    const { dispatch } = hostRig();
    dispatch.addTool({
      kind: 'analysis',
      implementation: {
        descriptor: { name: 'scan', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false } },
        description: 'Scans its input.',
        schema: z.strictObject({}),
        run: async () => {
          authorizeStepElements({ entities: ids('b-1', 'b-2'), edges: [], aggregates: [], derived: [] });
          return { status: 'ok', output: { count: 2 }, citations: [{ kind: 'element', ref: ids('x-9')[0] ?? { sourceId: SOURCE, entityType: 'Item', stableId: 'x-9' } }] };
        },
      },
    });
    const ran = await dispatch.run({ callId: 'c-1', name: 'scan', args: {} }, control());
    expect(ran.entry.references).toEqual([key('b-1'), key('b-2')]);
    authorizeStepElements({ entities: ids('c-1'), edges: [], aggregates: [], derived: [] });
    const again = await dispatch.run({ callId: 'c-2', name: 'scan', args: {} }, control());
    expect(again.entry.references).toEqual([key('b-1'), key('b-2')]);
  });

  it('writes a relationship in the record\'s key format', () => {
    const edge = { sourceId: SOURCE, type: 'LINK', from: 'a-1', to: 'a-2', stableId: 'e-1' };
    const end = (id: string) => ({ sourceId: SOURCE, entityType: 'Item', stableId: id });
    const keys = viewKeysOf({ entities: [], edges: [edge], aggregates: [{ sourceId: SOURCE, aggregate: { type: 'LINK', from: end('a-1'), to: end('a-2') } }], derived: [{ sourceId: SOURCE, derived: { ruleId: 'r-1', from: end('a-1'), to: end('a-2') } }] });
    expect(readViewKeys(keys, SOURCE)).toMatchObject({ ok: true, refs: { edges: [edge] } });
    expect(keys).toHaveLength(3);
  });
});

describe('the cost and references of a step entry, by whether the step began work', () => {
  const ticking = () => {
    let at = 1_000;
    return () => (at += 7);
  };
  /** A read that names references, resolves them through the gate, and then is denied: it returns the denial, or throws the gate's. */
  const deniedRead = (path: 'returned' | 'thrown'): HostTool => ({
    ...referringTool([], true),
    kind: 'read',
    rowsAtMost: () => 1,
    implementation: {
      ...referringTool([], true).implementation,
      run: () => (path === 'returned' ? Promise.resolve({ status: 'refused', code: 'not-found' }) : Promise.reject(new ExtensionRefusal({ code: 'NOT_FOUND' }))),
    },
  });

  it('gives a denied step an all-zero cost and no references on the returned and the thrown path, while its event keeps its own time', async () => {
    for (const path of ['returned', 'thrown'] as const) {
      const { dispatch, events } = hostRig({ reading: () => reading([node('a-1')]) }, { now: ticking() });
      dispatch.addTool(deniedRead(path));
      const asked = dispatch.run({ callId: 'c-1', name: 'refer', args: { keys: [key('a-1')] } }, control());
      const entry = path === 'returned' ? (await asked).entry : await asked.then(() => undefined, () => dispatch.takeFailedStep()?.entry);
      const event = parseAuditDetail(events[0]?.detail).step;
      expect(event?.outcome, path).toBe('denied');
      expect(event?.cost.timeMs, path).toBeGreaterThan(0);
      expect(entry, path).toMatchObject({ cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 }, references: [] });
    }
  });

  it('gives a step refused before it began work a zero cost and no references, and so the host\'s own abort before dispatch', async () => {
    const { dispatch } = hostRig({}, { now: ticking() });
    for (const asked of [{ callId: 'c-1', name: 'no_such_tool', args: {} }, { callId: 'c-2', name: 'get_elements', args: { entities: 'x' } }]) {
      expect((await dispatch.run(asked, control())).entry).toMatchObject({ cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 }, references: [] });
    }
    const stop = new AbortController();
    const stopped = hostRig({ signal: stop.signal }, { now: ticking() });
    stopped.dispatch.addTool({ ...referringTool([], true) });
    stop.abort('cancel');
    const refused = await stopped.dispatch.run({ callId: 'c-1', name: 'refer', args: { keys: [key('a-1')] } }, control());
    expect(refused).toMatchObject({ outcome: 'refused', entry: { cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 }, references: [] } });
    expect(parseAuditDetail(stopped.events[0]?.detail).step?.codes).toEqual(['cancelled']);
  });

  it('keeps the cost and references of an analysis that read its inputs and was then refused, with or without a stop code', async () => {
    for (const ending of [{ status: 'refused', code: 'cancelled' }, { status: 'refused', code: 'limit-elements' }, { status: 'refused', code: 'input-empty' }] as const) {
      const { dispatch } = hostRig({ reading: () => reading([node('a-1')]) }, { now: ticking() });
      dispatch.addTool({ ...referringTool([], true), implementation: { ...referringTool([], true).implementation, run: () => Promise.resolve(ending) } });
      const ran = await dispatch.run({ callId: 'c-1', name: 'refer', args: { keys: [key('a-1')] } }, control());
      expect(ran.outcome, ending.code).toBe('refused');
      expect(ran.entry.cost.timeMs, ending.code).toBeGreaterThan(0);
      expect(ran.entry.references, ending.code).toEqual([key('a-1')]);
    }
  });
});
