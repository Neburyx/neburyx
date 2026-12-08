import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HostTool } from '@neburyx/ee-assistant-agent';
import { checkToolPolicy, checkToolRegistry, policyToolOf, policyToolOfProduct, type PolicyContext, type PolicyTool } from './tool-policy.js';
import type { Tool } from './tool-registry.js';

const CONTEXT: PolicyContext = {
  operations: ['get_elements', 'byId', 'expand'],
  ceilings: { steps: 4, reads: 20, pages: 5, concurrentReads: 1, references: 100 },
  runCeilings: { steps: 12 },
};
const keysTool = (): HostTool => ({
  kind: 'analysis',
  implementation: {
    descriptor: { name: 'count_keys', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string' } } }, required: ['keys'], additionalProperties: false }, outputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    description: 'Counts the keys it is given.',
    schema: z.strictObject({ keys: z.array(z.string()) }),
    run: async () => ({ status: 'ok', output: {}, citations: [] }),
  },
});
const reasons = (tool: PolicyTool, context: PolicyContext = CONTEXT) => checkToolPolicy(tool, context).failures;
const strict = (shape: z.ZodRawShape) => z.strictObject(shape);
const read = (over: Partial<PolicyTool> = {}): PolicyTool => ({ name: 'get_elements', kinds: ['read'], schema: strict({ keys: z.array(z.string()) }), operation: 'get_elements', ...over });
const product = (over: Partial<Tool>): Tool => ({ name: 'view', kind: 'view', parameters: [], available: true, ...over });

describe('a source in a reference', () => {
  const reference = { sourceId: z.string(), entityType: z.string(), stableId: z.string() };
  it('is part of the reference: it passes in an element reference and in a reference that names its form', () => {
    expect(reasons(read({ schema: strict({ entities: z.array(strict(reference)) }) }))).toEqual([]);
    expect(reasons(read({ schema: strict({ relationships: z.array(strict({ form: z.literal('stored'), sourceId: z.string(), type: z.string() })) }) }))).toEqual([]);
  });

  it('is a scope field everywhere else: an argument of its own, or a field of an object that is no reference', () => {
    expect(reasons(read({ schema: strict({ sourceId: z.string() }) })).join()).toContain('scope field: sourceId');
    expect(reasons(read({ schema: strict({ entities: z.array(strict({ sourceId: z.string(), note: z.string() })) }) })).join()).toContain('scope field: sourceId');
  });

  it('is a scope field in an object that only borrows the name of a field of a reference', () => {
    expect(reasons(read({ schema: strict({ filter: z.array(strict({ form: z.string(), sourceId: z.string() })) }) })).join()).toContain('scope field: sourceId');
    expect(reasons(read({ schema: strict({ filter: z.array(strict({ form: z.literal('other'), sourceId: z.string() })) }) })).join()).toContain('scope field: sourceId');
  });

  it('is judged the same way in the descriptor of the arguments', () => {
    const inputSchema = { type: 'object', additionalProperties: false, properties: { entities: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { sourceId: { type: 'string' }, entityType: { type: 'string' }, stableId: { type: 'string' } } } } } };
    expect(reasons(read({ inputSchema }))).toEqual([]);
    const smuggled = { ...inputSchema, properties: { filter: { type: 'object', additionalProperties: false, properties: { sourceId: { type: 'string' } } } } };
    expect(reasons(read({ inputSchema: smuggled })).join()).toContain('scope field: sourceId');
    const borrowed = { type: 'object', additionalProperties: false, properties: { filter: { type: 'object', additionalProperties: false, properties: { form: { type: 'string', const: 'other' }, sourceId: { type: 'string' } } } } };
    expect(reasons(read({ inputSchema: borrowed })).join()).toContain('scope field: sourceId');
  });
});

describe('the tool policy check on the tools of the rig', () => {
  it('passes a read tool, an analysis tool, a screening stand-in, today\'s `view` and a folder intent, and reports each kind and its ceilings', () => {
    const analysis: HostTool = keysTool();
    const screening: HostTool = { ...keysTool(), kind: 'screening' };
    const results = checkToolRegistry(
      [
        policyToolOf('count_keys', analysis),
        policyToolOf('screen_stand_in', screening),
        policyToolOfProduct(product({ name: 'view', kind: 'view' })),
        policyToolOfProduct(product({ name: 'byId', kind: 'intent', parameters: ['id'] })),
        read(),
      ],
      CONTEXT,
    );
    expect(results.map((result) => [result.name, result.kind, result.ok])).toEqual([
      ['count_keys', 'analysis', true],
      ['screen_stand_in', 'screening', true],
      ['view', 'analysis', true],
      ['byId', 'read', true],
      ['get_elements', 'read', true],
    ]);
    expect(results[4]?.ceilings).toEqual({ turn: ['steps', 'reads', 'pages', 'concurrentReads'], run: ['steps'] });
    expect(results[0]?.ceilings.turn).toEqual(['steps']);
  });
});

describe('the tool policy check fails a planted tool with the reason', () => {
  it('names no kind, two kinds or an unknown kind', () => {
    expect(reasons(read({ kinds: [] }))).toContain('the tool is of none of the three kinds');
    expect(reasons(read({ kinds: ['read', 'analysis'] }))).toContain('the tool is of more than one kind');
    expect(reasons(read({ kinds: ['writer'] }))).toContain('the tool is of none of the three kinds');
  });

  it.each(['sourceId', 'investigationId', 'actor', 'mask'])('holds a scope field `%s`', (field) => {
    expect(reasons(read({ schema: strict({ keys: z.array(z.string()), [field]: z.string() }) }))).toContain(`the arguments hold a scope field: ${field}`);
  });

  it.each(['query', 'cypher'])('holds a free-text query field `%s`', (field) => {
    expect(reasons(read({ schema: strict({ [field]: z.string() }) }))).toContain(`the arguments hold a query field: ${field}`);
  });

  it.each([
    ['a snake_case source field', { source_id: z.string() }],
    ['a snake_case actor field', { actor_id: z.string() }],
    ['a scope field in a nested object', { filter: z.strictObject({ sourceId: z.string() }) }],
    ['a query field in a list of objects', { clauses: z.array(z.strictObject({ cypher: z.string() })) }],
  ])('holds %s', (_label, shape) => {
    expect(reasons(read({ schema: strict(shape) })).some((reason) => reason.startsWith('the arguments hold a'))).toBe(true);
  });

  it('has an open schema', () => {
    expect(reasons(read({ schema: z.object({ keys: z.array(z.string()) }) as never }))).toContain('the schema of the arguments is not strict');
    expect(reasons(read({ inputSchema: { additionalProperties: true, properties: {} } }))).toContain('the descriptor of the arguments is open');
  });

  it('is a read with no operation, or with one the gate has not registered, or an analysis bound to one', () => {
    expect(reasons(read({ operation: undefined }))).toContain('a read tool is bound to no operation');
    expect(reasons(read({ operation: 'free_cypher' }))).toContain('a read tool is bound to an operation the gate has not registered');
    expect(reasons(read({ kinds: ['analysis'] }))).toContain('only a read tool is bound to an operation');
  });

  it('has no ceiling configured, naming the ceiling', () => {
    expect(reasons(read(), { ...CONTEXT, ceilings: { steps: 4 } })).toEqual([
      'the per-turn ceiling reads is not configured',
      'the per-turn ceiling pages is not configured',
      'the per-turn ceiling concurrentReads is not configured',
    ]);
    expect(reasons(read({ kinds: ['analysis'], operation: undefined }), { ...CONTEXT, ceilings: {} })).toEqual(['the per-turn ceiling steps is not configured']);
    expect(reasons(read(), { ...CONTEXT, ceilings: { ...CONTEXT.ceilings, steps: 0 } })).toEqual(['the per-turn ceiling steps is not configured']);
  });

  it('is offered twice in a registry', () => {
    const results = checkToolRegistry([read(), read()], CONTEXT);
    expect(results.map((result) => result.ok)).toEqual([false, false]);
    expect(results[0]?.failures).toEqual(['the name is offered more than once']);
  });
});

describe('a pattern tool of the host dispatch', () => {
  const pattern = (operation?: string): HostTool => ({ ...keysTool(), kind: 'pattern', ...(operation === undefined ? {} : { operation }) });

  it('fails when it is bound to no operation', () => {
    expect(reasons(policyToolOf('pack_pattern_0', pattern()))).toContain('a read tool is bound to no operation');
  });

  it('fails when its operation is one the gate has not registered', () => {
    expect(reasons(policyToolOf('pack_pattern_0', pattern('pattern_unregistered')))).toContain('a read tool is bound to an operation the gate has not registered');
  });

  it('passes as a read when its operation is registered, with the read ceilings', () => {
    const [result] = checkToolRegistry([policyToolOf('pack_pattern_0', pattern('byId'))], CONTEXT);
    expect(result).toEqual({ name: 'pack_pattern_0', kind: 'read', ok: true, ceilings: { turn: ['steps', 'reads', 'pages', 'concurrentReads'], run: ['steps'] }, failures: [] });
  });
});

describe('the check run over a whole registry', () => {
  it('takes a registry and a context only, and returns one result per tool in order', () => {
    const results = checkToolRegistry([read({ name: 'a_tool' }), read({ name: 'b_tool', operation: 'byId' })], CONTEXT);
    expect(results.map((result) => result.name)).toEqual(['a_tool', 'b_tool']);
    expect(checkToolRegistry([], CONTEXT)).toEqual([]);
  });
});
