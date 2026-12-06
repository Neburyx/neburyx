import type { ToolResult } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { NOT_STARTED_CODE, SHARED_COVERAGE_KEY, mergeRuns } from './analysis-merge.js';

const ref = (id: string) => ({ kind: 'element' as const, ref: { sourceId: 's', entityType: 't', stableId: id } });
const coverage = { scope: 'input' as const, retrieved: { quality: 'exact' as const, value: 1, scope: 'input' }, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'not-retrieved' }, uncounted: 0 };
const ok = (groups: unknown[], citations = [ref('a')], skipped: unknown[] = []): ToolResult => ({ status: 'ok', output: { groups, skipped, valueKeyConfigured: true }, citations, coverage });
const partial = (groups: unknown[], code: string): ToolResult => ({ ...(ok(groups) as Extract<ToolResult, { status: 'ok' }>), status: 'partial', omitted: [{ code, count: { quality: 'lowerBound', value: 2, scope: 'input' } }] });
const node = { basis: 'node', identifiers: [], actors: [], counts: [] };
const value = (text: string) => ({ basis: 'value', value: text, identifiers: [], actors: [], counts: [] });

describe('merging the runs of one projection', () => {
  it('is failed with the first failed code when any run failed, whatever the others gave', () => {
    expect(mergeRuns([ok([node]), { status: 'failed', code: 'x' }, { status: 'failed', code: 'y' }], 0, true)).toEqual({ status: 'failed', code: 'x' });
  });

  it('is refused with the first code when every run refused', () => {
    expect(mergeRuns([{ status: 'refused', code: 'one' }, { status: 'refused', code: 'two' }], 0, true)).toEqual({ status: 'refused', code: 'one' });
  });

  it('is partial when one run refused, adding its code, and never ok', () => {
    const merged = mergeRuns([ok([node, value('a')]), { status: 'refused', code: 'limit-steps' }], 0, true);
    expect(merged).toMatchObject({ status: 'partial', omitted: [{ code: 'limit-steps' }] });
  });

  it('keeps each run\'s omitted entry and never adds counts, and adds deadline for runs not started', () => {
    const merged = mergeRuns([partial([node], 'limit-steps'), partial([node], 'limit-steps')], 2, true);
    expect(merged.status === 'partial' && merged.omitted).toEqual([
      { code: 'limit-steps', count: { quality: 'lowerBound', value: 2, scope: 'input' } },
      { code: 'limit-steps', count: { quality: 'lowerBound', value: 2, scope: 'input' } },
      { code: NOT_STARTED_CODE },
      { code: NOT_STARTED_CODE },
    ]);
  });

  it('lists the node groups once, the value groups of every run, the citations once and one coverage', () => {
    const merged = mergeRuns([ok([node, value('a')], [ref('a'), ref('b')]), ok([node, value('b')], [ref('b'), ref('c')])], 0, true);
    expect(merged.status).toBe('ok');
    if (merged.status !== 'ok') return;
    expect(merged.output.groups).toEqual([node, value('a'), value('b')]);
    expect(merged.citations).toEqual([ref('a'), ref('b'), ref('c'), { kind: 'coverage', key: SHARED_COVERAGE_KEY }]);
    expect(merged.coverage).toEqual(coverage);
  });

  it('takes the node groups from the first run that finished', () => {
    const early = { ...node, counts: [{ name: 'early' }] };
    const merged = mergeRuns([partial([early], 'limit-steps'), ok([node])], 0, true);
    expect(merged.status === 'partial' && merged.output.groups).toEqual([node]);
  });

  it('takes the node groups from the later partial run when only it finished the node phase, shown by a value group it holds', () => {
    const early = { ...node, counts: [{ name: 'early' }] };
    const merged = mergeRuns([partial([early], 'limit-steps'), partial([node, value('a')], 'limit-steps')], 0, true);
    expect(merged.status === 'partial' && merged.output.groups).toEqual([node, value('a')]);
  });

  it('takes the first partial run\'s node groups when no run finished them', () => {
    const early = { ...node, counts: [{ name: 'early' }] };
    const merged = mergeRuns([partial([early], 'limit-steps'), partial([node], 'limit-steps')], 0, true);
    expect(merged.status === 'partial' && merged.output.groups).toEqual([early]);
  });

  it('adds one deadline entry for each run not started', () => {
    const merged = mergeRuns([ok([node])], 3, true);
    expect(merged.status === 'partial' && merged.omitted).toEqual([{ code: NOT_STARTED_CODE }, { code: NOT_STARTED_CODE }, { code: NOT_STARTED_CODE }]);
  });

  it('cites the coverage of a result that has findings and no coverage citation, once, and keeps one coverage', () => {
    const merged = mergeRuns([ok([node], [ref('a')]), ok([value('a')], [ref('b')])], 0, true);
    expect(merged.status === 'ok' && merged.citations.filter((citation) => citation.kind === 'coverage')).toEqual([{ kind: 'coverage', key: SHARED_COVERAGE_KEY }]);
    expect(merged.status === 'ok' && merged.coverage).toEqual(coverage);
  });
});
