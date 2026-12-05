import { parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SOURCE, hostRig } from './testing/host-rig.js';
import { UNKNOWN_TOOL_TEXT, type HostTool } from './host-dispatch.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
/** The names the product binds itself: a template tool, a folder intent, and the fixed tools. */
const PRODUCT_NAMES = ['expand', 'screen_list', 'view', 'typology', 'entity'];

/** A test-only analysis tool of the given name; `spy` records each run, so a test shows which implementation answered. */
function named(name: string, spy: string[]): HostTool {
  return {
    kind: 'analysis',
    implementation: {
      descriptor: {
        name,
        version: '1.0.0',
        kind: 'analysis',
        costClass: 'low',
        inputSchema: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 40 } }, required: ['text'], additionalProperties: false },
        outputSchema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false },
      },
      description: `The ${name} of the starter.`,
      schema: z.strictObject({ text: z.string().min(1).max(40) }),
      run: async () => {
        spy.push(name);
        return { status: 'ok', output: { count: 1 }, citations: [{ kind: 'element', ref: { sourceId: SOURCE, entityType: 'Item', stableId: 'a-1' } }] };
      },
    },
  };
}

const offeredNames = (rig: ReturnType<typeof hostRig>) => rig.dispatch.offers().map((offer) => offer.name);

describe.each(['expand', 'screen_list'])('a starter tool named like the product tool `%s`', (name) => {
  it('is omitted by default, and a call by that name reaches no starter code (the product owns the name)', async () => {
    const spy: string[] = [];
    const rig = hostRig({}, { reserved: PRODUCT_NAMES });
    expect(rig.dispatch.addTool(named(name, spy))).toBe(false);
    expect(offeredNames(rig)).not.toContain(name);
    const text = await rig.dispatch.dispatch({ callId: 'c1', name, args: { text: 'x' } }, control());
    expect(spy).toEqual([]);
    expect(text).toBe(UNKNOWN_TOOL_TEXT);
    expect(parseAuditDetail(rig.events[0]?.detail).step).toMatchObject({ outcome: 'not-offered' });
  });

  it('is offered under one host alias that runs the starter code, is stable within the run and appears once', async () => {
    const spy: string[] = [];
    const rig = hostRig({}, { reserved: PRODUCT_NAMES });
    expect(rig.dispatch.addTool(named(name, spy), { onCollision: 'alias', dispatchId: 'starter-1' })).toBe(true);
    const offered = offeredNames(rig);
    const alias = offered.find((offer) => offer !== 'get_elements');
    expect(alias).toBeDefined();
    expect(alias).not.toBe(name);
    expect(PRODUCT_NAMES).not.toContain(alias);
    expect(new Set(offered).size).toBe(offered.length);
    expect(offeredNames(rig)).toEqual(offered);
    const text = await rig.dispatch.dispatch({ callId: 'c1', name: alias ?? '', args: { text: 'x' } }, control());
    expect(JSON.parse(text).status).toBe('ok');
    expect(spy).toEqual([name]);
    const step = parseAuditDetail(rig.events[0]?.detail).step;
    expect(step).toMatchObject({ dispatchId: 'starter-1', tool: name, outcome: 'ok' });
  });
});

describe.each(['view', 'typology', 'entity'])('the product tool `%s`', (name) => {
  it('keeps its name when a starter tool takes it: the starter is omitted and never runs', async () => {
    const spy: string[] = [];
    const rig = hostRig({}, { reserved: PRODUCT_NAMES });
    rig.dispatch.addTool(named(name, spy));
    expect(offeredNames(rig)).toEqual(['get_elements']);
    await rig.dispatch.dispatch({ callId: 'c1', name, args: { text: 'x' } }, control());
    expect(spy).toEqual([]);
  });
});

describe('the catalogue of one host dispatch', () => {
  it('lists no name twice and every offered name has one implementation, with several colliding starters', () => {
    const spy: string[] = [];
    const rig = hostRig({}, { reserved: PRODUCT_NAMES });
    for (const name of ['expand', 'screen_list', 'view']) rig.dispatch.addTool(named(name, spy), { onCollision: 'alias' });
    rig.dispatch.addTool(named('count_other', spy));
    const offered = offeredNames(rig);
    expect(new Set(offered).size).toBe(offered.length);
    const entries = rig.dispatch.entries().filter((entry) => entry.offeredName !== undefined);
    expect(entries.map((entry) => entry.offeredName).sort()).toEqual([...offered].sort());
    expect(new Set(entries.map((entry) => entry.dispatchId)).size).toBe(entries.length);
    for (const product of PRODUCT_NAMES) expect(offered).not.toContain(product);
  });
});
