import type { Count, GraphEdge, GraphNode, SummaryReading } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { parseStoredEntry, rebuildEntry, refsOf, type StoredEntry } from './notes-rebuild.js';

const ref = (entityType: string, stableId: string) => ({ sourceId: 'demo', entityType, stableId });
const W1 = ref('widget', 'W-1');
const W2 = ref('widget', 'W-2');
const node = (r: ReturnType<typeof ref>, title: string): GraphNode => ({ ref: r, display: { title, type: r.entityType }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const aggregateRef = { sourceId: 'demo', aggregate: { type: 'USES', from: W1, to: W2 } };
const edge = (count: Count | undefined, observedAt?: string): GraphEdge => ({ ref: aggregateRef, ...(count === undefined ? {} : { memberCount: count }), from: W1, to: W2, type: 'USES', direction: 'from-to', semantics: 'stored', ...(observedAt === undefined ? {} : { observedAt }), properties: [], evidenceRefs: [], qualityFlags: [] });
const reading = (nodes: GraphNode[], edges: GraphEdge[]): SummaryReading => ({ nodes, edges, unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 });
const count = (quality: Count['quality'], value?: number): Count => ({ quality, ...(value === undefined ? {} : { value }), scope: 's' });

const entry = (): StoredEntry => ({
  tokenId: 'tok-1',
  generatedBy: 'person-1',
  modelRef: 'model',
  promptId: 'case-summary',
  promptVersion: '1',
  generatedAt: '2026-11-15T10:00:00.000Z',
  wordListVersion: 2,
  label: 'AI-drafted',
  inputRefs: [{ key: 'n1', kind: 'entity', ref: W1 }, { key: 'n2', kind: 'entity', ref: W2 }, { key: 'n3', kind: 'entity', ref: ref('widget', 'W-3') }, { key: 'e1', kind: 'relationship', ref: aggregateRef }],
  sentences: [
    { text: '‹widget#1› is linked to ‹widget#2›.', placeholders: [{ name: '‹widget#1›', descriptor: { kind: 'entity', ref: W1 } }, { name: '‹widget#2›', descriptor: { kind: 'entity', ref: W2 } }], cites: [{ key: 'n1', kind: 'entity', ref: W1 }, { key: 'n2', kind: 'entity', ref: W2 }] },
    { text: 'The relationship shows ‹count#1› items.', placeholders: [{ name: '‹count#1›', descriptor: { kind: 'count', relationship: aggregateRef, scope: 'members' } }], cites: [{ key: 'e1', kind: 'relationship', ref: aggregateRef }] },
    { text: 'The link was recorded ‹time#1›.', placeholders: [{ name: '‹time#1›', descriptor: { kind: 'time', relationship: aggregateRef, field: 'observedAt' } }], cites: [{ key: 'e1', kind: 'relationship', ref: aggregateRef }] },
  ],
});

const texts = (rebuilt: ReturnType<typeof rebuildEntry>): string[] => rebuilt.sentences.map((sentence) => sentence.text);
const ANA = node(W1, 'Ana Silva');
const BO = node(W2, 'Bo Chen');

describe('rebuilding a stored sentence for a viewer', () => {
  it('resolves entity, count and time slots from the viewer\'s own reading, with their own titles and quality label', () => {
    const rebuilt = rebuildEntry(entry(), reading([ANA, BO], [edge(count('estimated', 48), '2026-03-04T10:00:00Z')]));
    expect(texts(rebuilt)).toEqual(['Ana Silva is linked to Bo Chen.', 'The relationship shows ~48 (estimated) items.', 'The link was recorded 2026-03-04T10:00:00Z.']);
    expect(rebuilt).toMatchObject({ tokenId: 'tok-1', modelRef: 'model', generatedAt: '2026-11-15T10:00:00.000Z', label: 'AI-drafted' });
    expect(rebuilt.sentences[0]?.citations).toEqual([{ kind: 'entity', ref: W1, title: 'Ana Silva', type: 'widget' }, { kind: 'entity', ref: W2, title: 'Bo Chen', type: 'widget' }]);
  });

  it('shows another viewer their own quality label for the same count, and the masked title they are shown', () => {
    const rebuilt = rebuildEntry(entry(), reading([node(W1, 'A••• S•••'), BO], [edge(count('lowerBound', 50), '2026-03-04T10:00:00Z')]));
    expect(texts(rebuilt)).toEqual(['A••• S••• is linked to Bo Chen.', 'The relationship shows ≥ 50 (lower bound) items.', 'The link was recorded 2026-03-04T10:00:00Z.']);
  });

  it('counts, for each entry, the elements it was made from that the viewer is shown, and notes what access left out', () => {
    expect(rebuildEntry(entry(), reading([ANA, BO], [edge(count('exact', 3))])).coverage).toBe('3 of 4 elements this summary was made from are shown to you');
    expect(rebuildEntry(entry(), { ...reading([ANA], []), omitted: true }).coverage).toBe('1 of 4 elements this summary was made from are shown to you · Some items may be hidden by your access.');
  });

  it('drops, silently, a sentence that cites or names an element the viewer cannot see', () => {
    const rebuilt = rebuildEntry(entry(), reading([ANA], [edge(count('exact', 3), '2026-03-04T10:00:00Z')]));
    expect(texts(rebuilt)).toEqual(['The relationship shows 3 (exact) items.', 'The link was recorded 2026-03-04T10:00:00Z.']);
  });

  it('drops a sentence whose count is unknown for the viewer, or whose time field they do not have', () => {
    expect(texts(rebuildEntry(entry(), reading([ANA, BO], [edge(count('unknown'), '2026-03-04T10:00:00Z')])))).toEqual(['Ana Silva is linked to Bo Chen.', 'The link was recorded 2026-03-04T10:00:00Z.']);
    expect(texts(rebuildEntry(entry(), reading([ANA, BO], [edge(count('exact', 3))])))).toEqual(['Ana Silva is linked to Bo Chen.', 'The relationship shows 3 (exact) items.']);
  });

  it('returns an entry with no sentences when every sentence is dropped, with nothing that says why', () => {
    const rebuilt = rebuildEntry(entry(), reading([], []));
    expect(rebuilt.sentences).toEqual([]);
    expect(JSON.stringify(rebuilt)).not.toMatch(/removed|dropped|hidden/i);
  });

  it('gives the type name of a type placeholder as the viewer\'s profile gives it', () => {
    const typed: StoredEntry = { ...entry(), sentences: [{ text: 'The ‹type#1› is listed.', placeholders: [{ name: '‹type#1›', descriptor: { kind: 'type', of: { kind: 'entity', ref: W1 } } }], cites: [] }] };
    expect(texts(rebuildEntry(typed, reading([node(W1, 'Ana Silva')], [])))).toEqual(['The widget is listed.']);
  });
});

describe('a title the gate cut, in a rebuilt entry', () => {
  const cut = (n: GraphNode, limit = 18): GraphNode => ({ ...n, display: { ...n.display, truncated: { limit } } });
  /** A sentence that names only a count but cites both ends and the relationship, so a cut end is cited and never named. */
  const citing = (): StoredEntry => {
    const base = entry();
    const sentence = base.sentences[1];
    if (sentence === undefined) throw new Error('fixture');
    return { ...base, sentences: [{ ...sentence, cites: [{ key: 'n1', kind: 'entity', ref: W1 }, { key: 'n2', kind: 'entity', ref: W2 }, { key: 'e1', kind: 'relationship', ref: aggregateRef }] }] };
  };
  const cited = (nodes: GraphNode[]) => rebuildEntry(citing(), reading(nodes, [edge(count('exact', 2))])).sentences[0]?.citations;

  it('shows the ellipsis after a cut title and carries the limit on the entity citation, with none for a title that was not cut', () => {
    expect(cited([cut(ANA), BO])?.slice(0, 2)).toEqual([
      { kind: 'entity', ref: W1, title: 'Ana Silva', shownTitle: 'Ana Silva…', titleCut: { limit: 18 }, type: 'widget' },
      { kind: 'entity', ref: W2, title: 'Bo Chen', type: 'widget' },
    ]);
  });

  it('gives a relationship citation the ellipsis on each cut end and the limit of the gate', () => {
    expect(cited([cut(ANA), BO])?.[2]).toMatchObject({ kind: 'relationship', title: 'Ana Silva → Bo Chen', shownTitle: 'Ana Silva… → Bo Chen', titleCut: { limit: 18 } });
    expect(cited([cut(ANA), cut(BO)])?.[2]).toMatchObject({ shownTitle: 'Ana Silva… → Bo Chen…', titleCut: { limit: 18 } });
  });

  it('gives a relationship citation no limit and no shown title when no end was cut', () => {
    expect(cited([ANA, BO])?.[2]).toEqual({ kind: 'relationship', ref: aggregateRef, title: 'Ana Silva → Bo Chen', type: 'USES' });
  });

  it('writes an end the reading lists no node for as its stable ID, with no ellipsis, beside a known cut end', () => {
    const rebuilt = rebuildEntry(citing(), reading([cut(ANA)], [edge(count('exact', 2))]));
    expect(rebuilt.sentences[0]).toBeUndefined();
    const edgeOnly: StoredEntry = { ...citing(), sentences: [{ ...(citing().sentences[0] as StoredEntry['sentences'][number]), cites: [{ key: 'e1', kind: 'relationship', ref: aggregateRef }] }] };
    expect(rebuildEntry(edgeOnly, reading([cut(ANA)], [edge(count('exact', 2))])).sentences[0]?.citations[0]).toMatchObject({ title: 'Ana Silva → W-2', shownTitle: 'Ana Silva… → W-2', titleCut: { limit: 18 } });
  });

  it('rebuilds an entry stored before the field existed with no migration: only its stored shape is read', () => {
    const stored = JSON.parse(JSON.stringify(citing())) as StoredEntry;
    expect(JSON.stringify(stored)).not.toMatch(/titleCut|shownTitle/);
    expect(rebuildEntry(stored, reading([cut(ANA), BO], [edge(count('exact', 2))])).sentences[0]?.citations[0]).toMatchObject({ shownTitle: 'Ana Silva…', titleCut: { limit: 18 } });
  });

  it('still leaves out a sentence that names a cut title as a placeholder', () => {
    expect(rebuildEntry(entry(), reading([cut(ANA), BO], [edge(count('exact', 2), '2026-03-04T10:00:00Z')])).sentences.map((sentence) => sentence.text)).toEqual(['The relationship shows 2 (exact) items.', 'The link was recorded 2026-03-04T10:00:00Z.']);
  });
});

describe('the references of the notes and what is trusted of a stored value', () => {
  it('lists every element an entry cites or names once, by kind, for one batch', () => {
    const refs = refsOf([entry(), entry()]);
    expect(refs.entities).toEqual([W1, W2, ref('widget', 'W-3')]);
    expect(refs.aggregates).toEqual([aggregateRef]);
    expect(refs.edges).toEqual([]);
    expect(refs.derived).toEqual([]);
  });

  it('accepts an entry of this shape and leaves out a stored value that is not', () => {
    expect(parseStoredEntry(JSON.parse(JSON.stringify(entry())))).toEqual(entry());
    expect(parseStoredEntry({ ...entry(), sentences: [{ text: 'x', placeholders: [{ name: '‹a#1›', descriptor: { kind: 'entity', ref: 'nope' } }], cites: [] }] })).toBeUndefined();
    expect(parseStoredEntry({ ...entry(), tokenId: 3 })).toBeUndefined();
    expect(parseStoredEntry({ ...entry(), generatedAt: 'yesterday' })).toBeUndefined();
    expect(parseStoredEntry({ ...entry(), inputRefs: undefined })).toBeUndefined();
    expect(parseStoredEntry('text')).toBeUndefined();
    expect(parseStoredEntry({ ...entry(), sentences: 'no' })).toBeUndefined();
  });
});

describe('value and tally slots for a viewer', () => {
  const withTier = (r: ReturnType<typeof ref>, title: string, value: unknown, masked = false): GraphNode => ({ ...node(r, title), properties: [{ key: 'tier', value, dataClass: 'text', masked }] });
  const valueEntry = (): StoredEntry => ({
    ...entry(),
    sentences: [{ text: '‹widget#1› is ‹value#1›.', placeholders: [{ name: '‹widget#1›', descriptor: { kind: 'entity', ref: W1 } }, { name: '‹value#1›', descriptor: { kind: 'value', of: [{ kind: 'entity', ref: W1 }, { kind: 'entity', ref: W2 }], key: 'tier' } }], cites: [{ key: 'n1', kind: 'entity', ref: W1 }] }],
  });
  const tallyEntry = (): StoredEntry => ({
    ...entry(),
    sentences: [{ text: 'Ana Silva owns ‹count#1›.', placeholders: [{ name: '‹count#1›', descriptor: { kind: 'tally', of: [W1, W2], suffix: 's' } }], cites: [{ key: 'n1', kind: 'entity', ref: W1 }] }],
  });

  it('rebuilds a value from the viewer\'s own reading, showing the masked value they are given and never a stored one', () => {
    expect(texts(rebuildEntry(valueEntry(), reading([withTier(W1, 'Ana Silva', 'gold'), withTier(W2, 'Bo Chen', 'gold')], [])))).toEqual(['Ana Silva is gold.']);
    expect(texts(rebuildEntry(valueEntry(), reading([withTier(W1, 'Ana Silva', 'g•••', true), withTier(W2, 'Bo Chen', 'g•••', true)], [])))).toEqual(['Ana Silva is g•••.']);
    expect(JSON.stringify(valueEntry())).not.toContain('gold');
  });

  it('shows a masked value of one element, and never confirms a comparison from values the policy masked, named together or apart', () => {
    const byPolicy = (owner: ReturnType<typeof ref>, title: string): GraphNode => ({ ...node(owner, title), properties: [{ key: 'tier', value: 'g•••', dataClass: 'text', masked: true, maskedBy: 'policy' }] });
    const masked = [byPolicy(W1, 'Ana Silva'), byPolicy(W2, 'Bo Chen')];
    const value = (name: string, ...owners: readonly ReturnType<typeof ref>[]) => ({ name, descriptor: { kind: 'value' as const, of: owners.map((owner) => ({ kind: 'entity' as const, ref: owner })), key: 'tier' } });
    const sentence = (text: string, ...placeholders: ReturnType<typeof value>[]): StoredEntry => ({ ...entry(), sentences: [{ text, placeholders, cites: [{ key: 'n1', kind: 'entity', ref: W1 }] }] });
    expect(texts(rebuildEntry(sentence('The tier is ‹value#1›.', value('‹value#1›', W1)), reading(masked, [])))).toEqual(['The tier is g•••.']);
    expect(texts(rebuildEntry(sentence('Both are ‹value#1›.', value('‹value#1›', W1, W2)), reading(masked, [])))).toEqual([]);
    const apart = sentence('‹value#1› differs from ‹value#2›.', value('‹value#1›', W1), value('‹value#2›', W2));
    expect(texts(rebuildEntry(apart, reading(masked, [])))).toEqual([]);
    expect(texts(rebuildEntry(apart, reading([withTier(W1, 'Ana Silva', 'gold'), withTier(W2, 'Bo Chen', 'silver')], [])))).toEqual(['gold differs from silver.']);
  });

  it('drops the sentence when an owner is hidden from the viewer, the property is absent, the owners now differ or the value is not a scalar', () => {
    expect(texts(rebuildEntry(valueEntry(), reading([withTier(W1, 'Ana Silva', 'gold')], [])))).toEqual([]);
    expect(texts(rebuildEntry(valueEntry(), reading([ANA, BO], [])))).toEqual([]);
    expect(texts(rebuildEntry(valueEntry(), reading([withTier(W1, 'Ana Silva', 'gold'), withTier(W2, 'Bo Chen', 'silver')], [])))).toEqual([]);
    expect(texts(rebuildEntry(valueEntry(), reading([withTier(W1, 'Ana Silva', ['gold']), withTier(W2, 'Bo Chen', ['gold'])], [])))).toEqual([]);
  });

  it('rebuilds a tally as the count of the elements shown with the type word and its ending, and drops it when one is hidden or the types differ', () => {
    expect(texts(rebuildEntry(tallyEntry(), reading([ANA, BO], [])))).toEqual(['Ana Silva owns 2 widgets.']);
    expect(texts(rebuildEntry(tallyEntry(), reading([ANA], [])))).toEqual([]);
    expect(texts(rebuildEntry(tallyEntry(), reading([ANA, { ...BO, display: { title: 'Bo Chen', type: 'gadget' } }], [])))).toEqual([]);
  });

  it('asks for the elements of value and tally slots in the one batch', () => {
    const refs = refsOf([valueEntry(), tallyEntry()]);
    expect(refs.entities.map((r) => r.stableId).sort()).toEqual(['W-1', 'W-2', 'W-3']);
  });
});

describe('rebuilding a stored sentence for a viewer something is hidden from', () => {
  const under = (hidden: boolean): SummaryReading => ({ ...reading([ANA, BO], [edge(count('exact', 3), '2026-03-04T10:00:00Z')]), readUnder: { policyVersion: 'p1', ...(hidden ? { hiddenTypes: { entityTypes: ['gadget'], relationshipTypes: [], names: ['gadget'], shown: { entityTypes: ['widget'], relationshipTypes: ['USES'], derivedRules: [] } } } : {}) } });

  it('leaves out, silently, a sentence that states a member count, and sends no coverage line', () => {
    const rebuilt = rebuildEntry({ ...entry(), policyVersion: 'p1' }, under(true));
    expect(texts(rebuilt)).toEqual(['Ana Silva is linked to Bo Chen.', 'The link was recorded 2026-03-04T10:00:00Z.']);
    expect(rebuilt.coverage).toBeUndefined();
  });

  it.each([['made under other access', 'p0'], ['that records no access', undefined]])('shows no sentence of an entry %s', (_case, policyVersion) => {
    const rebuilt = rebuildEntry({ ...entry(), ...(policyVersion === undefined ? {} : { policyVersion }) }, under(true));
    expect(rebuilt.sentences).toEqual([]);
    expect(rebuilt).not.toHaveProperty('coverage');
  });

  it('is as before where the decision hides no type', () => {
    const rebuilt = rebuildEntry(entry(), under(false));
    expect(texts(rebuilt)).toHaveLength(3);
    expect(rebuilt.coverage).toBe('3 of 4 elements this summary was made from are shown to you');
  });
});
