import { createCoverageStore, createEvidenceStore, createExpandCoverageStore, createHostDispatch, expandNamesOf, expandTool, getElementsOperation, getElementsTool, searchEntitiesTool, type HostTool } from '@neburyx/ee-assistant-agent';
import { toolListFailures } from '@neburyx-kit/agent-kit/testing';
import { describe, expect, it } from 'vitest';
import { STARTER_READS } from './starter-offering.js';
import { checkToolPolicy, checkToolRegistry, policyToolOf, type PolicyContext } from './tool-policy.js';

const STARTER_ALLOWLIST: readonly string[] = ['get_elements', 'search_entities', 'expand'];
const CONTEXT: PolicyContext = { operations: ['get_elements', 'search_entities', 'expand_neighbours'], ceilings: { steps: 4, reads: 20, pages: 5, concurrentReads: 1, references: 100 }, runCeilings: { steps: 12 } };
const CLOSED = () => ({ record: async () => undefined });

/** The three starter tools of one mapping, each read from the host dispatch as the host does; a mapping with no searchable property gives no search tool. */
function tools(searchable: boolean, reserved: readonly string[] = []): { readonly built: Record<string, HostTool>; readonly dispatch: ReturnType<typeof createHostDispatch> } {
  const record = createEvidenceStore(() => CLOSED()).record;
  const elements = getElementsTool({ sourceId: 'src-1', record });
  const search = searchEntitiesTool({ types: searchable ? [{ entityType: 'alpha', exact: ['code'], related: [] }] : [{ entityType: 'alpha', exact: [], related: [] }], record: createCoverageStore(() => CLOSED()).record, pageSize: 25, maxPages: 1 });
  const expand = expandTool({ sourceId: 'src-1', names: expandNamesOf({ entityTypes: [{ type: 'alpha', label: '', displayName: '' }, { type: 'beta', label: '', displayName: '' }], relationshipTypes: [{ type: 'LINKS' }] }), record: createExpandCoverageStore(() => CLOSED()).record, pageSize: 10 });
  if (expand === undefined) throw new Error('the mapping names nothing to expand');
  const operations = [getElementsOperation(), ...(search === undefined ? [] : [search.operation]), expand.operation];
  const dispatch = createHostDispatch({
    request: { principalId: 'p-1', principalRole: 'investigator', previewOn: true, traceId: 't-1', signal: new AbortController().signal } as never, // the dispatch is built to read the tools and never used to read
    scope: { sourceId: 'src-1', investigationId: 'inv-1', mask: true },
    durable: () => undefined,
    ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
    limits: { steps: { setting: 'STEPS', max: 12 }, pages: { setting: 'PAGES', max: 20 }, references: { setting: 'REFERENCES', max: 100 }, concurrentReads: { setting: 'CONCURRENT', max: 2 }, hops: { setting: 'HOPS', max: 4 }, rows: { setting: 'ROWS' } },
    ...(reserved.length === 0 ? {} : { reserved }),
    operations,
    bindings: { get_elements: { operation: 'get_elements' }, ...(search === undefined ? {} : { search_entities: { operation: 'search_entities' } }), expand: { operation: 'expand_neighbours' } },
  });
  const built: Record<string, HostTool> = {};
  const add = (name: string, operation: string, spec: Parameters<typeof dispatch.readTool>[0], wrap: (implementation: HostTool['implementation']) => HostTool['implementation'], counts: HostTool['counts'], reads?: number) => {
    const implementation = dispatch.readTool(spec);
    if (implementation === undefined) throw new Error(`${name} was not built`);
    built[name] = { implementation: wrap(implementation), kind: 'read', operation, counts, ...(reads === undefined ? {} : { reads }) };
  };
  add('get_elements', 'get_elements', elements.spec, elements.wrap, elements.counts);
  if (search !== undefined) add('search_entities', 'search_entities', search.spec, search.wrap, search.counts, search.reads);
  add('expand', 'expand_neighbours', expand.spec, expand.wrap, expand.counts, expand.reads);
  return { built, dispatch };
}

describe('the starter allowlist', () => {
  it('is the three starter names, which the host table of the starter tools holds exactly', () => {
    expect([...STARTER_READS.map((starter) => starter.name)].sort()).toEqual([...STARTER_ALLOWLIST].sort());
  });

  it('passes when the three tools are offered, and fails when one is missing or a fourth appears', () => {
    const check = (names: readonly string[]) => toolListFailures({ allowed: STARTER_ALLOWLIST, knownRemoved: [], assembled: [names], sent: [names], requireAllOnFirst: true });
    expect(check(Object.keys(tools(true).built))).toEqual([]);
    expect(check(['get_elements', 'expand']).join(' ')).toContain('search_entities');
    expect(check([...STARTER_ALLOWLIST, 'find_paths']).join(' ')).toContain('find_paths');
  });
});

describe('the policy check over the starter tools', () => {
  it('passes for each of the three tools: strict schema, bound to a registered operation, no scope or query field, ceilings configured', () => {
    const held = tools(true).built;
    const results = checkToolRegistry(Object.entries(held).map(([name, tool]) => policyToolOf(name, tool)), CONTEXT);
    expect(results.map((result) => [result.name, result.ok, result.failures])).toEqual([['get_elements', true, []], ['search_entities', true, []], ['expand', true, []]]);
    expect(results.every((result) => result.kind === 'read')).toBe(true);
  });

  it('fails a tool whose operation the gate has not registered', () => {
    const held = tools(true).built;
    for (const [name, tool] of Object.entries(held)) expect(checkToolPolicy(policyToolOf(name, tool), { ...CONTEXT, operations: [] }).ok).toBe(false);
  });

  it('offers no search tool when the mapping has no searchable property', () => {
    expect(Object.keys(tools(false).built).sort()).toEqual(['expand', 'get_elements']);
  });
});

describe('the name rule where agent mode also holds a product tool of the same name', () => {
  it('leaves the starter tool out by default and offers it under an alias when asked, and the product name stays the product tool', () => {
    const omitted = tools(true, ['expand']);
    omitted.dispatch.addTool(omitted.built.expand as HostTool);
    expect(omitted.dispatch.offers().map((offer) => offer.name)).not.toContain('expand');
    const aliased = tools(true, ['expand']);
    aliased.dispatch.addTool(aliased.built.expand as HostTool, { onCollision: 'alias' });
    const names = aliased.dispatch.offers().map((offer) => offer.name);
    expect(names).toContain('expand_starter');
    expect(names).not.toContain('expand');
  });
});
