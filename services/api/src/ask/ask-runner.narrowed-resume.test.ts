import type { AskNarrowedSearchInput, AskResumeInput, AskResumeRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { NEEDLE, PACK_A, PACK_B, narrowingRig, type NarrowingNames } from '../testing/narrowing-rig.js';

const BULK = 40;
const inputOf = (names: NarrowingNames, narrow: AskNarrowedSearchInput['narrow']): AskNarrowedSearchInput => ({ params: { entityTypes: [names.type, names.otherType], text: NEEDLE }, narrow });
const resumeOf = (names: NarrowingNames, group: 'exact' | 'related', cursor: string, narrow?: AskNarrowedSearchInput['narrow']): AskResumeInput =>
  ({ templateId: 'search', params: { entityTypes: [names.type, names.otherType], text: NEEDLE }, resume: { group, cursor }, ...(narrow === undefined ? {} : { narrow }) }) as AskResumeInput;

async function firstPage(names: NarrowingNames, narrow: AskNarrowedSearchInput['narrow']): Promise<{ rigged: ReturnType<typeof narrowingRig>; cursor: string }> {
  const rigged = narrowingRig(names, { bulk: BULK });
  const run = await rigged.runnerOf().searchNarrowed(inputOf(names, narrow));
  if (run.status !== 'ok') throw new Error('the first page was refused');
  const cursor = run.result.result.exactNextCursor;
  if (cursor === undefined) throw new Error('the first page has no next page');
  return { rigged, cursor };
}

const answered = (run: AskResumeRun) => {
  if (run.status !== 'ok' || run.result.templateId !== 'search-more') throw new Error(`not a page: ${JSON.stringify(run)}`);
  return run.result;
};

describe.each([['the first pack', PACK_A], ['a second pack with other names', PACK_B]])('the next page of a narrowed search, on %s', (_pack, names) => {
  it('keeps the property: the page holds only entities matching it, and says what it was narrowed to', async () => {
    const { rigged, cursor } = await firstPage(names, { group: 'exact', property: names.property });
    const narrow = { group: 'exact' as const, property: names.property };
    const page = answered(await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, narrow)));
    expect(page.narrowed).toEqual({ group: 'exact', property: names.property, entityTypes: [names.type] });
    expect(page.result.group === 'exact' ? page.result.nodes.length : 0).toBeGreaterThan(0);
  });

  it('refuses the cursor of a property-narrowed page resumed without the narrowing, or with another property, with CURSOR_INVALIDATED', async () => {
    const { rigged, cursor } = await firstPage(names, { group: 'exact', property: names.property });
    for (const narrow of [undefined, { group: 'exact' as const, property: names.other }, { group: 'exact' as const }]) {
      const run = await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, narrow));
      expect(run, JSON.stringify(narrow)).toEqual({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });
    }
  });

  it('refuses the cursor of a search that was not narrowed when it is resumed with a property', async () => {
    const rigged = narrowingRig(names, { bulk: BULK });
    const first = await rigged.searching.search({ traceId: 't', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: NEEDLE, entityTypes: [names.type, names.otherType], matchModes: ['exact'] });
    const cursor = first.exactNextCursor ?? '';
    const run = await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, { group: 'exact', property: names.property }));
    expect(run).toEqual({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });
  });

  it('refuses a narrowing that names another group than the one resumed, before any read', async () => {
    const { rigged, cursor } = await firstPage(names, { group: 'exact', property: names.property });
    rigged.executor.calls.length = 0;
    const run = await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, { group: 'related', property: names.reference }));
    expect(run).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(rigged.executor.calls).toEqual([]);
  });

  it('is refused with AUDIT_UNAVAILABLE when the audit record cannot be written', async () => {
    const { rigged, cursor } = await firstPage(names, { group: 'exact', property: names.property });
    rigged.store.down = true;
    const run = await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, { group: 'exact', property: names.property }));
    expect(run).toEqual({ status: 'refused', refusal: { code: 'AUDIT_UNAVAILABLE' } });
  });
});
