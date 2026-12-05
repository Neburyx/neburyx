import { describe, expect, it } from 'vitest';
import { UNKNOWN_TOOL_TEXT } from './host-dispatch.js';
import { createStarterCatalogue } from './starter-catalogue.js';
import { SOURCE, hostRig } from './testing/host-rig.js';

const MAPPINGS = [
  { name: 'first mapping', entity: 'alpha', neighbour: 'beta', relationship: 'LINKS', property: 'code' },
  { name: 'second mapping', entity: 'gamma', neighbour: 'delta', relationship: 'TOUCHES', property: 'label' },
] as const;

describe.each(MAPPINGS)('a starter tool whose name the host already binds, on the $name', (names) => {
  const make = (onCollision: 'omit' | 'alias') => {
    const catalogue = createStarterCatalogue({
      sourceId: SOURCE,
      searchable: [{ entityType: names.entity, exact: [names.property], related: [] }],
      descriptions: { entityTypes: [{ type: names.entity, label: '', displayName: '' }, { type: names.neighbour, label: '', displayName: '' }], relationshipTypes: [{ type: names.relationship }] },
      durable: () => ({ record: async () => undefined }),
      sourcePage: 10,
      search: { pageSize: 10, maxPages: 1 },
    });
    const ran: string[] = [];
    const made = hostRig({ runner: (_scope, record) => ({ run: async () => (ran.push('starter-run'), record('run'), { status: 'refused', refusal: { code: 'NOT_FOUND' } } as never) }) }, { operations: catalogue.operations, bindings: catalogue.bindings, reserved: ['expand'] });
    const product: string[] = [];
    const offered = catalogue.install(made.dispatch, { onCollision });
    /** The seat of the Assistant's product tool: the production assembly that merges the product tools with the dispatch's offers does not exist yet (the agent port composes none), so this stand-in routes a name to the dispatch when it offers it and to the product tool otherwise, which is the rule the name set states. */
    const call = async (name: string, args: Record<string, unknown>) => {
      if (made.dispatch.offers().some((offer) => offer.name === name)) return made.dispatch.dispatch({ callId: `c-${name}`, name, args }, { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
      if (name === 'expand') {
        product.push('product-expand');
        return 'product';
      }
      return UNKNOWN_TOOL_TEXT;
    };
    return { ...made, ran, product, offered, call };
  };
  const expandArgs = { entity: { sourceId: SOURCE, entityType: names.entity, stableId: 'hub' }, neighbourTypes: [names.neighbour] };

  it('leaves the starter out by default: install reports only what is offered, and a call by the name runs no starter read', async () => {
    const made = make('omit');
    expect(made.offered).not.toContain('expand');
    expect(made.offered).not.toContain('expand_starter');
    expect(made.offered).toContain('search_entities');
    expect(made.offered).toEqual(made.dispatch.offers().map((offer) => offer.name));
    expect(await made.call('expand', expandArgs)).toBe('product');
    expect(made.product).toEqual(['product-expand']);
    expect(made.ran).toEqual([]);
  });

  it('offers it under an alias when asked, and the alias runs the starter read while the product name stays unbound here', async () => {
    const made = make('alias');
    expect(made.offered).toContain('expand_starter');
    expect(made.offered).not.toContain('expand');
    expect(made.offered).toEqual(made.dispatch.offers().map((offer) => offer.name));
    await made.call('expand_starter', expandArgs);
    expect(made.ran).toEqual(['starter-run']);
    expect(made.product).toEqual([]);
    expect(await made.call('expand', expandArgs)).toBe('product');
    expect(made.product).toEqual(['product-expand']);
    expect(made.ran).toEqual(['starter-run']);
  });
});
