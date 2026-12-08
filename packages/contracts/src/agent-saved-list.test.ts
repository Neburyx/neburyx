import { describe, expect, it } from 'vitest';
import { agentCheckedListResponseSchema } from './agent-checked-list.js';
import { savedCheckedListDocumentSchema, savedCheckedListResponseSchema, saveCheckedListRequestSchema } from './agent-saved-list.js';
import { entityViewKey } from './view-keys.js';

const RUN = '0192f000-0000-7000-8000-00000000c0de';
const KEY_A = entityViewKey({ sourceId: 'alpha', entityType: 'TypeA', stableId: 'a-1' });
const KEY_B = entityViewKey({ sourceId: 'alpha', entityType: 'TypeB', stableId: 'b-1' });

/** A valid saved list of two checks: one read check with two references, one that did not run. */
const document = () => ({
  listId: '0192f000-0000-7000-8000-0000000000f1',
  savedBy: '0192f000-0000-7000-8000-000000000001',
  savedAt: '2026-12-03T22:14:00.000Z',
  runId: RUN,
  runShortId: RUN.slice(0, 8),
  sourceId: 'alpha',
  bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: 'plan.1', sourceIdentity: 'i1' },
  runState: 'finished',
  references: [KEY_A, KEY_B],
  items: [
    { check: { checkId: 'read-selection', version: { plan: 'plan.1' }, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 2 } }] }, refs: [0, 1] },
    { check: { checkId: 'run-patterns:0', version: { plan: 'plan.1', patternList: 'l1' }, label: 'A pattern', state: 'not-run', reason: 'no-anchor-found', reasonClass: 'execution', figures: [] }, refs: [] },
  ],
});

const parses = (value: unknown): boolean => savedCheckedListDocumentSchema.safeParse(value).success;

describe('the saved checked list document', () => {
  it('refuses a key outside the closed schema at any depth', () => {
    const base = document();
    const [first, second] = base.items;
    if (first === undefined || second === undefined) throw new Error('the fixture has two checks');
    expect(parses({ ...base, title: 'A title' })).toBe(false);
    expect(parses({ ...base, bindings: { ...base.bindings, name: 'n' } })).toBe(false);
    expect(parses({ ...base, items: [{ ...first, note: 'free text' }, second] })).toBe(false);
    expect(parses({ ...base, items: [{ ...first, check: { ...first.check, value: 'a property value' } }, second] })).toBe(false);
    const [figure] = first.check.figures;
    expect(parses({ ...base, items: [{ ...first, check: { ...first.check, figures: [{ ...figure, title: 'x' }] } }, second] })).toBe(false);
    expect(parses({ ...base, items: [{ ...first, check: { ...first.check, figures: [{ ...figure, count: { quality: 'exact', value: '2' } }] } }, second] })).toBe(false);
    expect(parses({ ...base, references: [KEY_A, 'a free text'] })).toBe(false);
    expect(parses(base)).toBe(true);
  });

  it('refuses a figure with no declared kind or a count with no label', () => {
    const base = document();
    const [first, second] = base.items;
    if (first === undefined || second === undefined) throw new Error('the fixture has two checks');
    const noKind = { unit: 'entities', count: { quality: 'exact', value: 2 } };
    const noLabel = { kind: 'read', unit: 'entities', count: { value: 2 } };
    expect(parses({ ...base, items: [{ ...first, check: { ...first.check, figures: [noKind] } }, second] })).toBe(false);
    expect(parses({ ...base, items: [{ ...first, check: { ...first.check, figures: [noLabel] } }, second] })).toBe(false);
  });

  it('refuses references of another source, repeated, or named out of the list, and checks of another plan', () => {
    const base = document();
    const [first, second] = base.items;
    if (first === undefined || second === undefined) throw new Error('the fixture has two checks');
    expect(parses({ ...base, references: [KEY_A, entityViewKey({ sourceId: 'beta', entityType: 'TypeB', stableId: 'b-1' })] })).toBe(false);
    expect(parses({ ...base, references: [KEY_A, KEY_A] })).toBe(false);
    expect(parses({ ...base, items: [{ ...first, refs: [0, 2] }, second] })).toBe(false);
    expect(parses({ ...base, items: [{ ...first, refs: [0, 0] }, second] })).toBe(false);
    expect(parses({ ...base, items: [{ ...first, check: { ...first.check, version: { plan: 'plan.2' } } }, second] })).toBe(false);
    expect(parses({ ...base, runShortId: 'ffffffff' })).toBe(false);
  });

  it('keeps a partial result only for a run that reached a limit, with the limit named', () => {
    expect(parses({ ...document(), runState: 'limit-reached', resultKind: 'partial', limit: 'time' })).toBe(true);
    expect(parses({ ...document(), runState: 'limit-reached', resultKind: 'partial' })).toBe(false);
    expect(parses({ ...document(), resultKind: 'partial', limit: 'time' })).toBe(false);
    expect(parses({ ...document(), runState: 'cancelled' })).toBe(false);
  });
});

describe('the save request', () => {
  it('carries the run identifier and nothing else', () => {
    expect(saveCheckedListRequestSchema.safeParse({ runId: RUN }).success).toBe(true);
    for (const extra of [{ document: {} }, { items: [] }, { figures: [] }, { references: [KEY_A] }, { list: {} }, { other: 1 }]) expect(saveCheckedListRequestSchema.safeParse({ runId: RUN, ...extra }).success).toBe(false);
    expect(saveCheckedListRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('a saved list as a reader is shown it', () => {
  const notRun = { checkId: 'widen', version: { plan: 'plan.1' }, state: 'not-run', figures: [] };
  const list = (over: Record<string, unknown> = {}) => ({ runId: RUN, runState: 'limit-reached', planVersion: 'plan.1', counts: { 'not-run': 1 }, items: [notRun], ...over });
  const answer = (shown: unknown) => ({ savedAt: '2026-12-03T22:14:00.000Z', runShortId: RUN.slice(0, 8), list: shown });

  it('allows another reader a check not run with no reason, and a partial result with no limit; a run\'s own list allows neither', () => {
    expect(savedCheckedListResponseSchema.safeParse(answer(list())).success).toBe(true);
    expect(savedCheckedListResponseSchema.safeParse(answer(list({ resultKind: 'partial' }))).success).toBe(true);
    expect(agentCheckedListResponseSchema.safeParse(list()).success).toBe(false);
    expect(agentCheckedListResponseSchema.safeParse(list({ items: [{ ...notRun, reason: 'not-mapped', reasonClass: 'plan' }], resultKind: 'partial' })).success).toBe(false);
  });

  it('refuses, in every list, a limit with no partial result and a reason on a check that ran', () => {
    expect(savedCheckedListResponseSchema.safeParse(answer(list({ limit: 'time' }))).success).toBe(false);
    const ran = { ...notRun, state: 'completed', reason: 'not-mapped', reasonClass: 'plan' };
    expect(savedCheckedListResponseSchema.safeParse(answer(list({ counts: { completed: 1 }, items: [ran] }))).success).toBe(false);
  });

  it('refuses a stored check not run without its reason: the document keeps what the saver saw', () => {
    const base = document();
    const [first, second] = base.items;
    if (first === undefined || second === undefined) throw new Error('the fixture has two checks');
    const { reason: _reason, reasonClass: _reasonClass, ...bare } = second.check;
    expect(parses({ ...base, items: [first, { ...second, check: bare }] })).toBe(false);
  });
});
