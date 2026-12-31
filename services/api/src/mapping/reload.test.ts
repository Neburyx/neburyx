import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { baseSource, fileOf, type Json } from '../testing/mapping.js';
import { createLiveMapping } from './live.js';
import { parseMapping } from './load.js';
import { reloadStep } from './reload.js';
import { authBlockOf, SSO_PROVIDER } from '../testing/sign-in-mapping.js';

const folder = mkdtempSync(join(tmpdir(), 'reload-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let counter = 0;
function fileWith(text: string): string {
  counter += 1;
  const path = join(folder, `mapping-${counter}.yaml`);
  writeFileSync(path, text);
  return path;
}

const held = (...sources: Json[]) => parseMapping(fileOf(...sources), 'held.yaml');
const withEntities = (extra: Json[]) => baseSource({ entities: [...(baseSource()['entities'] as Json[]), ...extra] });

describe('the reload step', () => {
  it('applies a valid file that differs, and lists the sources added, changed and removed', () => {
    const before = held(baseSource(), baseSource({ id: 'second' }), baseSource({ id: 'third' }));
    const path = fileWith(fileOf(withEntities([{ type: 'node_c', label: 'NodeC', stable_id: 'ref' }]), baseSource({ id: 'second' }), baseSource({ id: 'fourth' })));
    const step = reloadStep({ path, held: before, extensionLoaded: false });
    expect(step).toMatchObject({ kind: 'applied', added: ['fourth'], changed: ['demo'], removed: ['third'] });
    if (step.kind !== 'applied') throw new Error('not applied');
    expect(step.mapping.sources.map((source) => source.id)).toEqual(['demo', 'second', 'fourth']);
  });

  it('applies a change of a budget', () => {
    const step = reloadStep({ path: fileWith(fileOf(baseSource({ budgets: { max_page: 20 } }))), held: held(baseSource()), extensionLoaded: false });
    expect(step).toMatchObject({ kind: 'applied', changed: ['demo'] });
  });

  it('applies a file that starts or stops setting a retention at its default, since it decides who holds the number', () => {
    const before = held(baseSource());
    const set = `${fileOf(baseSource())}retention:\n  deleted_investigations_days: 30\n`;
    expect(reloadStep({ path: fileWith(set), held: before, extensionLoaded: false })).toMatchObject({ kind: 'applied' });
    expect(reloadStep({ path: fileWith(fileOf(baseSource())), held: parseMapping(set, 'held.yaml'), extensionLoaded: false })).toMatchObject({ kind: 'applied' });
  });

  it('finds a file that gives the same mapping unchanged, whatever its comments and the order of its keys', () => {
    const before = held(baseSource());
    const reordered = `# a note\n${stringify({ sources: [Object.fromEntries(Object.entries(baseSource()).reverse())] })}`;
    expect(reloadStep({ path: fileWith(reordered), held: before, extensionLoaded: false })).toEqual({ kind: 'unchanged' });
  });

  it.each([
    ['a syntax error', 'sources: [\n  - id: demo\n   bad: ['],
    ['a key the schema does not know', fileOf(baseSource({ nope: true }))],
    ['an unknown entity type in a relationship', fileOf(baseSource({ relationships: [{ type: 'LINKS', from: 'node_a', to: 'nothing' }] }))],
    ['a file over one MiB', `${fileOf(baseSource())}# ${'x'.repeat(1_048_577)}\n`],
  ])('refuses %s with the loader message and holds the mapping', (_name, text) => {
    const step = reloadStep({ path: fileWith(text), held: held(baseSource()), extensionLoaded: false });
    expect(step.kind).toBe('refused');
    if (step.kind !== 'refused') throw new Error('not refused');
    expect(step.message.length).toBeGreaterThan(0);
    for (const secret of ['graph.example.test', 'DEMO_USER', 'DEMO_PASSWORD']) expect(step.message).not.toContain(secret);
  });

  it('refuses a missing file', () => {
    expect(reloadStep({ path: join(folder, 'no-such-file.yaml'), held: held(baseSource()), extensionLoaded: false }).kind).toBe('refused');
  });

  it.each([
    ['the address', { uri: 'neo4j+s://other.example.test:7687' }, 'the address of source demo changed'],
    ['the database', { database: 'other' }, 'the database of source demo changed'],
    ['the names of the credentials', { auth: { kind: 'basic', username_env: 'OTHER_USER', password_env: 'DEMO_PASSWORD' } }, 'the names of the credentials of source demo changed'],
  ])('refuses a change of %s of a source the process holds, with the restart message and no value, even when another source changed too', (_name, change, message) => {
    const path = fileWith(fileOf(baseSource(change), baseSource({ id: 'second', budgets: { max_page: 20 } })));
    const step = reloadStep({ path, held: held(baseSource(), baseSource({ id: 'second' })), extensionLoaded: false });
    expect(step).toEqual({ kind: 'refused', message: `${message}: it applies after a restart` });
  });

  it.each([
    ['a mode added', undefined, authBlockOf('sso')],
    ['a mode removed', authBlockOf('sso'), undefined],
    ['a mode changed', authBlockOf('sso'), { mode: 'user_based' }],
    ['the organization alone changed', authBlockOf('sso', { organization: 'A' }), authBlockOf('sso', { organization: 'B' })],
    ['the provider changed', authBlockOf('sso'), { ...authBlockOf('sso'), sso: { ...SSO_PROVIDER, client_id: 'another' } }],
  ])('refuses %s with the restart message', (_what, before, after) => {
    const text = (auth: unknown) => stringify({ ...(auth === undefined ? {} : { auth }), sources: [baseSource()] });
    const step = reloadStep({ path: fileWith(text(after)), held: parseMapping(text(before), 'held.yaml'), extensionLoaded: false });
    expect(step).toEqual({ kind: 'refused', message: 'the auth section changed: it applies after a restart' });
  });

  it('refuses a change of the types hidden from a role, and applies another change under the same rule', () => {
    const text = (hidden: unknown, overrides: Json = {}) => stringify({ auth: authBlockOf('sso'), sources: [baseSource({ ...(hidden === undefined ? {} : { hidden_types: hidden }), ...overrides })] }, { aliasDuplicateObjects: false });
    const of = (value: string) => parseMapping(value, 'held.yaml');
    const step = (held: string, next: string) => reloadStep({ path: fileWith(next), held: of(held), extensionLoaded: false });
    const rule = { viewer: { entities: ['node_a'] } };
    const refusal = { kind: 'refused', message: 'hidden_types changed: it applies after a restart' };
    expect(step(text(undefined), text(rule))).toEqual(refusal);
    expect(step(text(rule), text(undefined))).toEqual(refusal);
    expect(step(text(rule), text({ investigator: { entities: ['node_a'] } }))).toEqual(refusal);
    expect(step(text(rule), text(rule))).toEqual({ kind: 'unchanged' });
    expect(step(text(rule), text(rule, { budgets: { max_page: 20 } })).kind).toBe('applied');
    // what a reload swaps in is what the process then reads
    const live = createLiveMapping(of(text(undefined)));
    live.replace(of(text(rule)));
    expect(live.typeRules).toEqual({ demo: { viewer: { entities: ['node_a'], relationships: [] } } });
  });

  describe('what is hidden from a role', () => {
    const NODE_C: Json = { type: 'node_c', label: 'NodeC', stable_id: 'ref' };
    const [nodeA, nodeB] = baseSource()['entities'] as [Json, Json];
    const RULE = { viewer: { entities: ['node_a'], relationships: ['LINKS'] } };
    const ruled = (overrides: Json = {}) => baseSource({ entities: [nodeA, nodeB, NODE_C], hidden_types: RULE, ...overrides });
    const text = (...sources: Json[]) => stringify({ auth: authBlockOf('sso'), sources }, { aliasDuplicateObjects: false });
    const of = (value: string) => parseMapping(value, 'held.yaml');
    const step = (before: string, next: string) => reloadStep({ path: fileWith(next), held: of(before), extensionLoaded: false });
    const refusal = { kind: 'refused', message: 'hidden_types changed: it applies after a restart' };

    it.each([
      ['the label of a hidden type alone', { entities: [{ ...nodeA, label: 'CanaryLabel' }, nodeB, NODE_C] }],
      ['a declared type that takes the label of a hidden one', { entities: [nodeA, nodeB, NODE_C, { type: 'canary_type', label: 'NodeA', stable_id: 'id' }] }],
      ['the label of a visible type that becomes the label of a hidden one', { entities: [nodeA, { ...nodeB, label: 'NodeA' }, NODE_C] }],
    ])('refuses a change of %s with the rule as written untouched, naming no type and no label', (_what, change) => {
      expect(step(text(ruled()), text(ruled(change)))).toEqual(refusal);
    });

    it('refuses a change of the rule alone, which leaves the mapping hash of the source as it was', () => {
      const next = text(ruled({ hidden_types: { viewer: { entities: ['node_b'] } } }));
      expect(of(next).sources[0]?.configHash).toBe(of(text(ruled())).sources[0]?.configHash);
      expect(step(text(ruled()), next)).toEqual(refusal);
    });

    it('refuses a new source with a rule, and takes a new source without one', () => {
      expect(step(text(ruled()), text(ruled(), ruled({ id: 'second' })))).toEqual(refusal);
      expect(step(text(baseSource()), text(baseSource(), ruled({ id: 'second' })))).toEqual(refusal);
      expect(step(text(ruled()), text(ruled(), baseSource({ id: 'second' })))).toMatchObject({ kind: 'applied', added: ['second'] });
    });

    it('refuses to drop a source that has a rule, so that a second reload cannot bring it back without it', () => {
      const before = text(ruled(), baseSource({ id: 'second' }));
      expect(step(before, text(baseSource({ id: 'second' })))).toEqual(refusal);
      // what was refused is still held, so the source without its rule is compared with the one that has it
      expect(step(before, text(baseSource({ entities: [nodeA, nodeB, NODE_C] }), baseSource({ id: 'second' })))).toEqual(refusal);
      expect(step(before, text(ruled()))).toMatchObject({ kind: 'applied', removed: ['second'] });
    });

    it.each([
      ['a pii mark on a hidden type and on a visible one', { entities: [{ ...nodeA, pii: ['name'] }, { ...nodeB, pii: ['name'] }, NODE_C] }],
      ['the label of a visible type', { entities: [nodeA, { ...nodeB, label: 'Renamed' }, NODE_C] }],
      ['a declared type with a label of its own', { entities: [nodeA, nodeB, NODE_C, { type: 'node_d', label: 'NodeD', stable_id: 'id' }] }],
    ])('applies a change that leaves what is hidden as it was: %s', (_what, change) => {
      expect(step(text(ruled()), text(ruled(change)))).toMatchObject({ kind: 'applied', changed: ['demo'] });
    });

    it.each([
      ['a property is newly marked', [], ['name']],
      ['a mark is removed', ['name'], []],
      ["a mark's class changes", [{ property: 'name', class: 'name' }], [{ property: 'name', class: 'text' }]],
    ])('applies a file in which %s, under a rule that hides the same', (_what, before, after) => {
      const marked = (pii: readonly unknown[]) => text(ruled({ entities: [{ ...nodeA, pii }, nodeB, NODE_C] }));
      expect(step(marked(before), marked(after))).toMatchObject({ kind: 'applied', changed: ['demo'] });
    });

    it('finds unchanged a rule written another way that hides the same', () => {
      const shared = { entities: [nodeA, nodeB, { type: 'node_c', label: 'NodeA', stable_id: 'ref' }] };
      const named = (entities: string[]) => text(ruled({ ...shared, hidden_types: { viewer: { entities } } }));
      expect(step(named(['node_a']), named(['node_c', 'node_a']))).toEqual({ kind: 'unchanged' });
    });
  });

  it('refuses a change of the ai section with the restart message', () => {
    const text = stringify({ ai: { preview: true }, sources: [baseSource()] });
    const step = reloadStep({ path: fileWith(text), held: held(baseSource()), extensionLoaded: false });
    expect(step).toEqual({ kind: 'refused', message: 'the ai section changed: it applies after a restart' });
  });

  it('refuses, with the enterprise extension loaded, a source added or removed or a budget changed, and applies the same edit without it', () => {
    const before = held(baseSource());
    for (const text of [fileOf(baseSource(), baseSource({ id: 'second' })), fileOf(), fileOf(baseSource({ budgets: { max_page: 20 } }))]) {
      const loaded = reloadStep({ path: fileWith(text), held: before, extensionLoaded: true });
      expect(loaded.kind).toBe('refused');
      expect(reloadStep({ path: fileWith(text), held: before, extensionLoaded: false }).kind).toBe('applied');
    }
    const entityOnly = fileWith(fileOf(withEntities([{ type: 'node_c', label: 'NodeC', stable_id: 'ref' }])));
    expect(reloadStep({ path: entityOnly, held: before, extensionLoaded: true }).kind).toBe('applied');
  });
});
