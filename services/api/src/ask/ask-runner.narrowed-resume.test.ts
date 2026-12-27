import type { AskNarrowedSearchInput, AskResumeInput, AskResumeRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { NEEDLE, PACK_A, PACK_B, T_OTHER, narrowingRig, restrictedTo, mappingOf, type NarrowingNames } from '../testing/narrowing-rig.js';

const BULK = 40;
const inputOf = (names: NarrowingNames, narrow: AskNarrowedSearchInput['narrow']): AskNarrowedSearchInput => ({ params: { entityTypes: [names.type, names.otherType], text: NEEDLE }, narrow });
const resumeOf = (names: NarrowingNames, group: 'exact' | 'related', cursor: string, narrow?: AskNarrowedSearchInput['narrow']): AskResumeInput =>
  ({ templateId: 'search', params: { entityTypes: [names.type, names.otherType], text: NEEDLE }, resume: { group, cursor }, ...(narrow === undefined ? {} : { narrow }) }) as AskResumeInput;

async function firstPage(names: NarrowingNames, narrow: AskNarrowedSearchInput['narrow']): Promise<{ rigged: ReturnType<typeof narrowingRig>; cursor: string; firstIds: string[] }> {
  const rigged = narrowingRig(names, { bulk: BULK });
  const run = await rigged.runnerOf().searchNarrowed(inputOf(names, narrow));
  if (run.status !== 'ok') throw new Error('the first page was refused');
  const cursor = run.result.result.exactNextCursor;
  if (cursor === undefined) throw new Error('the first page has no next page');
  rigged.executor.calls.length = 0;
  return { rigged, cursor, firstIds: run.result.result.exact.map((node) => node.ref.stableId) };
}

const answered = (run: AskResumeRun) => {
  if (run.status !== 'ok' || run.result.templateId !== 'search-more') throw new Error(`not a page: ${JSON.stringify(run)}`);
  return run.result;
};

describe.each([['the first pack', PACK_A], ['a second pack with other names', PACK_B]])('the next page of a narrowed search, on %s', (_pack, names) => {
  it('sends the source nothing for a narrowed search of a person whose access is lost since the question', async () => {
    const rigged = narrowingRig(names, { bulk: BULK });
    const lost = () => Promise.reject(new AppError('UNAUTHENTICATED'));
    await expect(rigged.runnerOf(LOCAL_PRINCIPAL, {}, undefined, lost).searchNarrowed(inputOf(names, { group: 'exact' }))).rejects.toMatchObject({ name: 'ExtensionRefusal', code: 'UNAUTHENTICATED' });
    expect(rigged.executor.calls).toEqual([]);
    expect((await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'exact' }))).status).toBe('ok');
    expect(rigged.dataStatements().length).toBeGreaterThan(0);
  });

  it('refuses the next page of a search narrowed to a precomputed degree property to a person a type is hidden from, before any read', async () => {
    const mapping = mappingOf(names, { degreeProperty: true });
    const narrow = { group: 'exact' as const, property: names.property };
    const free = narrowingRig(names, { mapping, bulk: BULK });
    const first = await free.runnerOf().searchNarrowed({ params: { entityTypes: [names.type, names.otherType], text: NEEDLE }, narrow });
    const cursor = first.status === 'ok' ? (first.result.result.exactNextCursor ?? '') : '';
    expect(cursor).not.toBe('');
    const restricted = narrowingRig(names, { mapping, bulk: BULK, restricted: restrictedTo(names) });
    const run = await restricted.runnerOf().resume(resumeOf(names, 'exact', cursor, narrow));
    expect(run).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(restricted.executor.calls).toEqual([]);
  });

  it('keeps the property: the page holds only entities matching it, and says what it was narrowed to', async () => {
    const { rigged, cursor, firstIds } = await firstPage(names, { group: 'exact', property: names.property });
    const narrow = { group: 'exact' as const, property: names.property };
    const page = answered(await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, narrow)));
    expect(page.narrowed).toEqual({ group: 'exact', property: names.property, entityTypes: [names.type] });
    if (page.result.group !== 'exact') throw new Error('not the exact group');
    const ids = page.result.nodes.map((node) => node.ref.stableId);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).not.toContain(T_OTHER);
    expect(ids).not.toContain(NEEDLE);
    expect(ids.filter((id) => firstIds.includes(id))).toEqual([]);
  });

  it('gives the next page of a group-only narrowing, resumed without the narrowing, with no label', async () => {
    const { rigged, cursor } = await firstPage(names, { group: 'exact' });
    const page = answered(await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor)));
    expect(page).not.toHaveProperty('narrowed');
    expect(page.result.group).toBe('exact');
    const labelled = answered(await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, { group: 'exact' })));
    expect(labelled.narrowed).toMatchObject({ group: 'exact' });
  });

  it('refuses the cursor of a property-narrowed page resumed without the narrowing, or with another property, with CURSOR_INVALIDATED', async () => {
    const { rigged, cursor } = await firstPage(names, { group: 'exact', property: names.property });
    for (const narrow of [undefined, { group: 'exact' as const, property: names.other }, { group: 'exact' as const }]) {
      const run = await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, narrow));
      expect(run, JSON.stringify(narrow)).toEqual({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });
      expect(rigged.dataStatements()).toEqual([]);
    }
  });

  it('refuses the cursor of a search that was not narrowed when it is resumed with a property', async () => {
    const rigged = narrowingRig(names, { bulk: BULK });
    const first = await rigged.searching.search({ traceId: 't', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: NEEDLE, entityTypes: [names.type, names.otherType], matchModes: ['exact'] });
    const cursor = first.exactNextCursor ?? '';
    rigged.executor.calls.length = 0;
    const run = await rigged.runnerOf().resume(resumeOf(names, 'exact', cursor, { group: 'exact', property: names.property }));
    expect(run).toEqual({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });
    expect(rigged.dataStatements()).toEqual([]);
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
