import { describe, expect, it } from 'vitest';
import { askNarrowedScopeSchema, askNarrowedSearchInputSchema, askSearchableTypeSchema, askSearchNarrowSchema, askResumeInputSchema, askResumeResultSchema, isHeavyResult, PACK_PATTERN_TEMPLATE_ID, ASK_TEMPLATE_PARAMS, ASK_TEMPLATE_IDS, askRunResultSchema, askSummarySchema, storedSavedPatternParamsSchema, ASK_SUMMARY_MAX_CITATIONS, ASK_SUMMARY_MAX_SENTENCES, ASK_SUMMARY_MAX_SENTENCE_LENGTH } from './ask.js';

describe('the result of a run', () => {
  it('has a variant for each template of the catalog, one for a file query, one for a saved pattern and one for a pack\'s pattern, and no other', () => {
    expect(askRunResultSchema.options).toHaveLength(ASK_TEMPLATE_IDS.length + 3);
    expect(askRunResultSchema.options.map((option) => option.shape.templateId.value).sort()).toEqual([...ASK_TEMPLATE_IDS, 'file-query', 'saved-pattern', PACK_PATTERN_TEMPLATE_ID].sort());
  });

  it('says a saved run that stopped as heavy is heavy, and a saved run that ran is not', () => {
    const heavy = { templateId: 'saved-pattern', result: { status: 'heavy', templateVersion: '1', estimate: { quality: 'lowerBound', value: 500, scope: 'matches' }, threshold: 500, continueLimit: 25, notices: [], warnings: [] } };
    expect(askRunResultSchema.safeParse(heavy).success).toBe(true);
    expect(isHeavyResult(askRunResultSchema.parse(heavy))).toBe(true);
    const ok = { templateId: 'saved-pattern', result: { status: 'ok', templateVersion: '1', count: { quality: 'exact', value: 0, scope: 'matches' }, matches: [], nodes: [], edges: [], notices: [], warnings: [] } };
    expect(isHeavyResult(askRunResultSchema.parse(ok))).toBe(false);
    expect(askRunResultSchema.safeParse({ ...ok, result: { status: 'unavailable', reasons: [{ code: 'preset-removed' }] } }).success).toBe(false);
  });
});


const ANCHOR = { entityType: 'node_a', stableId: 'A-1' };
const PARAMS: Readonly<Record<string, Record<string, unknown>>> = {
  'shared-attribute': { ref: ANCHOR, attributeType: 'attr_type', via: 'attr_link', window: { days: 90 }, limit: 25 },
  'linked-entities': { ref: ANCHOR, targetType: 'target_type', via: ['link_type'], maxHops: 2 },
  entity: { ref: ANCHOR },
  'degree-preview': { ref: ANCHOR },
  expand: { ref: ANCHOR, relTypes: ['link_a'], neighborTypes: ['node_b'], direction: 'out', sort: 'observed', window: { days: 7 }, limit: 25 },
  'derived-rule-run': { ref: ANCHOR, ruleId: 'rule_a' },
  'derived-edge-support': { ruleId: 'rule_a', ends: [ANCHOR, { entityType: 'node_a', stableId: 'A-2' }] },
  search: { entityTypes: ['node_b'], text: 'PAY-77' },
  'shortest-paths': { ends: [ANCHOR, { entityType: 'node_a', stableId: 'A-2' }], relTypes: ['link_a'], maxHops: 3, limit: 5, direction: 'out' },
};
const paramsOf = (templateId: string) => ASK_TEMPLATE_PARAMS[templateId as keyof typeof ASK_TEMPLATE_PARAMS];

describe('the result of a path run', () => {
  const answer = { status: 'ok', paths: [], nodes: [], edges: [], capReached: false, partial: false, elapsedMs: 1, warnings: [] };
  const heavy = { status: 'heavy', estimate: { quality: 'lowerBound', value: 500, scope: 'paths:estimate' }, threshold: 500, continueLimit: 25, warnings: [] };

  it('carries the ok or the heavy answer of the paths contract, and only the heavy one is a heavy result', () => {
    expect(isHeavyResult(askRunResultSchema.parse({ templateId: 'shortest-paths', result: answer }))).toBe(false);
    expect(isHeavyResult(askRunResultSchema.parse({ templateId: 'shortest-paths', result: heavy }))).toBe(true);
  });

  it('refuses another template’s result under its id', () => {
    expect(askRunResultSchema.safeParse({ templateId: 'shortest-paths', result: { status: 'unavailable' } }).success).toBe(false);
  });
});

describe('the parameters of the templates an intent can name', () => {
  it.each(Object.entries(PARAMS))('accepts the parameters of a %s intent', (templateId, params) => {
    expect(paramsOf(templateId).safeParse(params).success).toBe(true);
  });

  it('holds the nine templates, and in no template a source, a mask, a cursor, a continue flag, a filter or a rank', () => {
    expect([...ASK_TEMPLATE_IDS].sort()).toEqual(['degree-preview', 'derived-edge-support', 'derived-rule-run', 'entity', 'expand', 'linked-entities', 'search', 'shared-attribute', 'shortest-paths']);
    const names = new Set(Object.values(ASK_TEMPLATE_PARAMS).flatMap((schema) => Object.keys(schema.shape)));
    for (const excluded of ['sourceId', 'mask', 'cursors', 'continue', 'filters', 'rank', 'typeahead']) expect(names.has(excluded)).toBe(false);
  });

  it.each([
    ['a parameter of another template', 'expand', { ...PARAMS['expand'], ruleId: 'rule_a' }],
    ['an unknown parameter', 'entity', { ref: ANCHOR, extra: 1 }],
    ['filters on an expand', 'expand', { ...PARAMS['expand'], filters: [{ property: 'p', op: 'eq', value: 'x' }] }],
    ['a rank on an expand', 'expand', { ...PARAMS['expand'], rank: { by: 'p' } }],
    ['a cursor on an expand', 'expand', { ...PARAMS['expand'], cursors: { node_b: 'abc' } }],
    ['a limit of 0 on an expand', 'expand', { ...PARAMS['expand'], limit: 0 }],
    ['a source on a search', 'search', { ...PARAMS['search'], sourceId: 'demo' }],
    ['a typeahead on a search', 'search', { ...PARAMS['search'], typeahead: true }],
    ['three ends on an edge support', 'derived-edge-support', { ruleId: 'r', ends: [ANCHOR, ANCHOR, ANCHOR] }],
    ['no neighbor types on an expand', 'expand', { ref: ANCHOR }],
    ['parameters of another template', 'linked-entities', PARAMS['shared-attribute']],
    ['one end on a path search', 'shortest-paths', { ...PARAMS['shortest-paths'], ends: [ANCHOR] }],
    ['no relationship type on a path search', 'shortest-paths', { ...PARAMS['shortest-paths'], relTypes: [] }],
    ['no hop count on a path search', 'shortest-paths', { ends: [ANCHOR, ANCHOR], relTypes: ['link_a'], limit: 5 }],
    ['a continue flag on a path search', 'shortest-paths', { ...PARAMS['shortest-paths'], continue: true }],
    ['hops above the ceiling on a path search', 'shortest-paths', { ...PARAMS['shortest-paths'], maxHops: 5 }],
    ['a cap above the ceiling on a path search', 'shortest-paths', { ...PARAMS['shortest-paths'], limit: 26 }],
    ['a source on a path search', 'shortest-paths', { ...PARAMS['shortest-paths'], sourceId: 'demo' }],
  ])('rejects %s', (_name, templateId, params) => {
    expect(paramsOf(templateId).safeParse(params).success).toBe(false);
  });

  it('takes a saved pattern in the stored form with the id and version and optionally the reference, and refuses the rest', () => {
    const id = '0195a000-0000-7000-8000-000000000001';
    expect(storedSavedPatternParamsSchema.safeParse({ patternId: id, patternVersion: 3, ref: ANCHOR }).success).toBe(true);
    expect(storedSavedPatternParamsSchema.safeParse({ patternId: id, patternVersion: 3 }).success).toBe(true);
    for (const bad of [{ patternId: 'not-an-id', patternVersion: 1 }, { patternId: id, patternVersion: 0 }, { patternKey: 'pat_1' }, { patternId: id, patternVersion: 1, name: 'x' }, {}]) {
      expect(storedSavedPatternParamsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('is not one of the templates of the catalog', () => {
    expect([...ASK_TEMPLATE_IDS]).not.toContain('saved-pattern');
  });
});

describe('the summary of a run answer', () => {
  const ref = { sourceId: 'demo', entityType: 'node_a', stableId: 'a-1' };
  const citation = (key: string, over: object = {}) => ({ key, element: ref, type: 'node_a', title: 'A', ...over });
  const summary = { sentences: [{ text: 'One match.', cites: ['n1'] }], citations: [citation('n1')] };

  it('takes a citation without titleCut as before, takes one with it, and refuses a titleCut that is not a positive whole limit or holds another key', () => {
    expect(askSummarySchema.safeParse(summary).success).toBe(true);
    expect(askSummarySchema.safeParse({ ...summary, citations: [citation('n1', { titleCut: { limitBytes: 1024 } })] }).success).toBe(true);
    for (const bad of [{}, { limitBytes: 0 }, { limitBytes: -5 }, { limitBytes: 1.5 }, { limitBytes: 1024, extra: true }]) {
      expect(askSummarySchema.safeParse({ ...summary, citations: [citation('n1', { titleCut: bad })] }).success).toBe(false);
    }
  });

  it('refuses a sentence with no key, a key no citation holds, a citation no sentence cites and two citations with one key', () => {
    expect(askSummarySchema.safeParse({ ...summary, sentences: [{ text: 'x', cites: [] }] }).success).toBe(false);
    expect(askSummarySchema.safeParse({ ...summary, sentences: [{ text: 'x', cites: ['n9'] }] }).success).toBe(false);
    expect(askSummarySchema.safeParse({ ...summary, citations: [citation('n1'), citation('n2')] }).success).toBe(false);
    expect(askSummarySchema.safeParse({ ...summary, citations: [citation('n1'), citation('n1')] }).success).toBe(false);
  });

  it('refuses citations of more than one source, and takes a relationship reference as an element', () => {
    const other = { sourceId: 'other', entityType: 'node_a', stableId: 'a-2' };
    const both = { sentences: [{ text: 'x', cites: ['n1', 'n2'] }], citations: [citation('n1'), citation('n2', { element: other })] };
    expect(askSummarySchema.safeParse(both).success).toBe(false);
    const edge = { sourceId: 'demo', type: 'HOLDS', from: 'a-1', to: 'a-2', stableId: 'r-1' };
    expect(askSummarySchema.safeParse({ ...summary, citations: [citation('n1', { element: edge, type: 'HOLDS', title: 'HOLDS: A → B' })] }).success).toBe(true);
  });

  it('refuses a summary over the limits of sentences, of a sentence and of citations, and takes one at each limit', () => {
    const keys = Array.from({ length: ASK_SUMMARY_MAX_CITATIONS }, (_, index) => `n${index + 1}`);
    const atLimit = { sentences: Array.from({ length: ASK_SUMMARY_MAX_SENTENCES }, (_, index) => ({ text: 'x'.repeat(ASK_SUMMARY_MAX_SENTENCE_LENGTH), cites: index === 0 ? keys : ['n1'] })), citations: keys.map((key) => citation(key)) };
    expect(askSummarySchema.safeParse(atLimit).success).toBe(true);
    expect(askSummarySchema.safeParse({ ...atLimit, sentences: [...atLimit.sentences, { text: 'x', cites: ['n1'] }] }).success).toBe(false);
    expect(askSummarySchema.safeParse({ ...atLimit, sentences: [{ text: 'x'.repeat(ASK_SUMMARY_MAX_SENTENCE_LENGTH + 1), cites: keys }] }).success).toBe(false);
    expect(askSummarySchema.safeParse({ ...atLimit, citations: [...atLimit.citations, citation('n41')] }).success).toBe(false);
  });
});

describe('the resume of a verified cursor', () => {
  const ref = { entityType: 'node_a', stableId: 'a-1' };
  const expand = { templateId: 'expand', params: { ref, neighborTypes: ['node_b'], direction: 'both', limit: 10 }, resume: { cursor: 'c-1' } };
  const search = { templateId: 'search', params: { text: 'widget', entityTypes: ['node_a'] }, resume: { group: 'exact', cursor: 'c-1' } };

  it('takes an expansion of one neighbor type and a search group, each with a cursor, and nothing else', () => {
    expect(askResumeInputSchema.safeParse(expand).success).toBe(true);
    expect(askResumeInputSchema.safeParse(search).success).toBe(true);
    expect(askResumeInputSchema.safeParse({ ...expand, params: { ...expand.params, neighborTypes: ['node_b', 'node_c'] } }).success).toBe(false);
    expect(askResumeInputSchema.safeParse({ ...expand, resume: { cursor: '' } }).success).toBe(false);
    expect(askResumeInputSchema.safeParse({ templateId: 'entity', params: { ref }, resume: { cursor: 'c-1' } }).success).toBe(false);
  });

  it('refuses a field that could carry query text, at the top level and inside the resume', () => {
    expect(askResumeInputSchema.safeParse({ ...expand, query: 'MATCH (n) RETURN n' }).success).toBe(false);
    expect(askResumeInputSchema.safeParse({ ...expand, resume: { cursor: 'c-1', query: 'x' } }).success).toBe(false);
    expect(askResumeInputSchema.safeParse({ ...search, resume: { group: 'cypher', cursor: 'c-1' } }).success).toBe(false);
    expect(askResumeInputSchema.safeParse({ ...search, resume: { group: 'startsWith', cursor: 'c-1' } }).success).toBe(false);
  });

  it('types the resumed result apart from a run result, which gains no variant', () => {
    expect(askResumeResultSchema.options.map((option) => option.shape.templateId.value)).toEqual(['expand', 'search-more']);
    expect(askRunResultSchema.options.map((option) => option.shape.templateId.value)).not.toContain('search-more');
    expect(askRunResultSchema.options).toHaveLength(ASK_TEMPLATE_IDS.length + 3);
  });
});

describe('the narrowing of a search', () => {
  const params = { text: 'widget', entityTypes: ['node_a'] };

  it('takes a group, and a property for the exact and the related group only', () => {
    expect(askSearchNarrowSchema.safeParse({ group: 'exact' }).success).toBe(true);
    expect(askSearchNarrowSchema.safeParse({ group: 'related', property: 'p' }).success).toBe(true);
    expect(askSearchNarrowSchema.safeParse({ group: 'evidence' }).success).toBe(true);
    expect(askSearchNarrowSchema.safeParse({ group: 'evidence', property: 'p' }).success).toBe(false);
    expect(askSearchNarrowSchema.safeParse({ group: 'startsWith' }).success).toBe(false);
    expect(askSearchNarrowSchema.safeParse({ group: 'exact', property: '' }).success).toBe(false);
  });

  it('is strict: a field that could carry query text is refused, at the top level and inside the narrowing', () => {
    expect(askNarrowedSearchInputSchema.safeParse({ params, narrow: { group: 'exact', property: 'p' } }).success).toBe(true);
    expect(askNarrowedSearchInputSchema.safeParse({ params, narrow: { group: 'exact', cypher: 'x' } }).success).toBe(false);
    expect(askNarrowedSearchInputSchema.safeParse({ params, narrow: { group: 'exact' }, query: 'x' }).success).toBe(false);
    expect(askNarrowedSearchInputSchema.safeParse({ params }).success).toBe(false);
  });

  it('labels what a search was narrowed to and lists the searchable properties of a type', () => {
    expect(askNarrowedScopeSchema.safeParse({ group: 'exact', property: 'p', entityTypes: ['node_a'] }).success).toBe(true);
    expect(askNarrowedScopeSchema.safeParse({ group: 'exact', entityTypes: [], extra: 1 }).success).toBe(false);
    expect(askSearchableTypeSchema.safeParse({ entityType: 'node_a', exact: ['p'], related: [] }).success).toBe(true);
    expect(askSearchableTypeSchema.safeParse({ entityType: 'node_a', exact: ['p'] }).success).toBe(false);
  });

  it('is carried by the resume of a search page only for the group that is resumed', () => {
    const resume = { templateId: 'search', params, resume: { group: 'exact', cursor: 'c-1' } };
    expect(askResumeInputSchema.safeParse({ ...resume, narrow: { group: 'exact', property: 'p' } }).success).toBe(true);
    expect(askResumeInputSchema.safeParse({ ...resume, narrow: { group: 'related', property: 'p' } }).success).toBe(false);
    const expand = { templateId: 'expand', params: { ref: { entityType: 'node_a', stableId: 'a-1' }, neighborTypes: ['node_b'] }, resume: { cursor: 'c-1' } };
    expect(askResumeInputSchema.safeParse({ ...expand, narrow: { group: 'exact' } }).success).toBe(false);
  });
});
