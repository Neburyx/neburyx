import { createHostDispatch, createStarterCatalogue, type HostTool } from '@neburyx/ee-assistant-agent';
import { toolListFailures } from '@neburyx-kit/agent-kit/testing';
import { describe, expect, it } from 'vitest';
import { STARTER_READS } from './starter-offering.js';
import { checkToolPolicy, checkToolRegistry, policyToolOf, type PolicyContext } from './tool-policy.js';

const STARTER_ALLOWLIST: readonly string[] = ['get_elements', 'search_entities', 'expand'];
const CONTEXT: PolicyContext = { operations: ['get_elements', 'search_entities', 'expand_neighbours'], ceilings: { steps: 4, reads: 20, pages: 5, concurrentReads: 1, references: 100 }, runCeilings: { steps: 12 } };
const CLOSED = () => ({ record: async () => undefined });

/** The three starter tools of one mapping, built by the production catalogue and read from the host dispatch as the host does; a mapping with no searchable property gives no search tool. */
function tools(searchable: boolean, reserved: readonly string[] = []): { readonly built: Record<string, HostTool>; readonly dispatch: ReturnType<typeof createHostDispatch>; readonly catalogue: ReturnType<typeof createStarterCatalogue> } {
  const catalogue = createStarterCatalogue({
    sourceId: 'src-1',
    searchable: [{ entityType: 'alpha', exact: searchable ? ['code'] : [], related: [] }],
    descriptions: { entityTypes: [{ type: 'alpha', label: '', displayName: '' }, { type: 'beta', label: '', displayName: '' }], relationshipTypes: [{ type: 'LINKS' }] },
    durable: () => CLOSED(),
    sourcePage: 10,
    search: { pageSize: 10, maxPages: 2 },
  });
  const dispatch = createHostDispatch({
    request: { principalId: 'p-1', principalRole: 'investigator', previewOn: true, traceId: 't-1', signal: new AbortController().signal } as never, // the dispatch is built to read the tools and never used to read
    scope: { sourceId: 'src-1', investigationId: 'inv-1', mask: true },
    durable: () => undefined,
    ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
    limits: { steps: { setting: 'STEPS', max: 12 }, pages: { setting: 'PAGES', max: 20 }, references: { setting: 'REFERENCES', max: 100 }, concurrentReads: { setting: 'CONCURRENT', max: 2 }, hops: { setting: 'HOPS', max: 4 }, rows: { setting: 'ROWS' } },
    ...(reserved.length === 0 ? {} : { reserved }),
    operations: catalogue.operations,
    bindings: catalogue.bindings,
  });
  return { built: { ...catalogue.build(dispatch) }, dispatch, catalogue };
}

describe('the starter allowlist', () => {
  it('is the three starter names of the catalogue plus find_paths, which the host table of the starter tools holds exactly', () => {
    expect([...STARTER_READS.map((starter) => starter.name)].sort()).toEqual([...STARTER_ALLOWLIST, 'find_paths'].sort());
  });

  it('passes when the three tools are offered, and fails when one is missing or a fourth appears', () => {
    const check = (names: readonly string[]) => toolListFailures({ allowed: STARTER_ALLOWLIST, knownRemoved: [], assembled: [names], sent: [names], requireAllOnFirst: true });
    const installed = tools(true);
    expect(check(installed.catalogue.install(installed.dispatch))).toEqual([]);
    expect(check(['get_elements', 'expand']).join(' ')).toContain('search_entities');
    expect(check([...STARTER_ALLOWLIST, 'run_query']).join(' ')).toContain('run_query');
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
