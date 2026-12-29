import { investigationResponseSchema, restoreViewResponseSchema, type PolicyDecision } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { Seams } from '../seams/seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { saved, started, VOCABULARIES, type Words } from '../testing/reopen-rig.js';

/** What the signed-in person's decision on the source says at the time of a request. */
interface Access {
  readonly masked: boolean;
  readonly sensitive: boolean;
  readonly reveal: boolean;
  readonly hidden: boolean;
  readonly grants: number;
}

const WIDE: Access = { masked: false, sensitive: true, reveal: true, hidden: false, grants: 1 };
const NARROWINGS: readonly (readonly [string, Partial<Access>])[] = [
  ['the source is masked now', { masked: true }],
  ['the sensitive-properties grant is removed', { sensitive: false, reveal: false }],
  ['the right to unmask is taken', { reveal: false }],
  ['a type is restricted now', { hidden: true }],
];

const signedIn = (words: Words, access: () => Access) => (restricting: Seams['policy']): Seams['policy'] => {
  const { decidePerson, decideSource } = restricting;
  if (decidePerson === undefined || decideSource === undefined) throw new Error('the policy under test decides the person and the source');
  const of = (decision: PolicyDecision, ofSource: boolean): PolicyDecision => {
    if (!decision.allowed) return decision;
    const { masked, sensitive, reveal, hidden, grants } = access();
    const person = `investigator.g${String(grants)}`;
    return {
      ...decision,
      sensitiveGrant: sensitive,
      maskSensitive: masked,
      mayReveal: reveal,
      restrictedEntityTypes: ofSource && hidden ? [words.hidden] : [],
      restrictedRelationshipTypes: [],
      policyVersion: ofSource ? `${person}.s${sensitive ? '1' : '0'}.m${masked ? '1' : '0'}` : person,
    };
  };
  return { ...restricting, decidePerson: async (asked) => of(await decidePerson(asked), false), decideSource: async (asked) => of(await decideSource(asked), true) };
};

describe.each(VOCABULARIES)('what a reopened view says of access that narrowed since it was saved, with $hidden', (words) => {
  async function reopened(first: Access = WIDE) {
    const work = await saved(words);
    let access = first;
    const app = await started(words, {}, work.store, { policy: signedIn(words, () => access) });
    const path = `/v1/investigations/${work.id}`;
    const read = async () => investigationResponseSchema.parse((await app.read(work.id)).json());
    /** Reads the draft and saves it unchanged. */
    const save = async () => {
      const { draft, basis } = await read();
      const { layout, queryContext, notes } = draft;
      const answer = await app.app.inject({ method: 'PUT', url: `${path}/draft`, headers: { 'if-match': `"${String(draft.version)}"` }, payload: { layout, queryContext, notes, basis } });
      expect(answer.statusCode, answer.body).toBe(200);
    };
    const post = async (url: string) => app.app.inject({ method: 'POST', url: `${path}${url}`, headers: { 'if-match': `"${String((await read()).draft.version)}"` }, ...(url === '/views' ? { payload: { name: 'As seen', notes: null } } : {}) });
    const says = async () => (await read()).accessChanged ?? false;
    return { ...app, work, read, save, post, says, change: (next: Partial<Access>) => (access = { ...access, ...next }) };
  }

  it('says nothing of a draft with no recorded access, however narrow the access is', async () => {
    const view = await reopened({ masked: true, sensitive: false, reveal: false, hidden: true, grants: 1 });
    expect(await view.says()).toBe(false);
    await view.app.close();
  });

  it.each(NARROWINGS)('says so when %s, until the next accepted save, changed content or not', async (_name, narrower) => {
    const view = await reopened();
    await view.save();
    expect(await view.says()).toBe(false);
    view.change({ ...narrower, grants: 2 });
    expect(await view.says()).toBe(true);
    await view.save();
    expect(await view.says()).toBe(false);
    await view.app.close();
  });

  it('says nothing after a change of the grants elsewhere, or of access that widens', async () => {
    const view = await reopened({ masked: true, sensitive: false, reveal: false, hidden: true, grants: 1 });
    await view.save();
    view.change({ grants: 2 });
    expect(await view.says()).toBe(false);
    view.change({ ...WIDE, grants: 3 });
    expect(await view.says()).toBe(false);
    await view.app.close();
  });

  it('says so at once when a named view saved under wider access is restored', async () => {
    const view = await reopened();
    await view.save();
    const named = await view.post('/views');
    expect(named.statusCode, named.body).toBe(201);
    view.change({ sensitive: false, reveal: false, grants: 2 });
    await view.save();
    expect(await view.says()).toBe(false);
    const restored = await view.post(`/views/${named.json<{ view: { id: string } }>().view.id}/restore`);
    expect(restoreViewResponseSchema.parse(restored.json()).accessChanged).toBe(true);
    expect(await view.says()).toBe(true);
    await view.save();
    expect(await view.says()).toBe(false);
    await view.app.close();
  });

  it('keeps no record and says nothing for a person no sign-in resolved', async () => {
    const work = await saved(words);
    const app = await started(words, {}, work.store);
    expect(work.store.drafts.map((draft) => draft.access)).toEqual([undefined]);
    expect(work.store.namedViews.map((view) => view.access)).toEqual([undefined]);
    expect(investigationResponseSchema.parse((await app.read(work.id)).json()).accessChanged).toBeUndefined();
    await app.app.close();
  });
});

describe.each(VOCABULARIES)('an investigation whose access narrows before anything is saved, with $hidden', (words) => {
  it.each(NARROWINGS)('says so on the next open when %s', async (_name, narrower) => {
    let access = WIDE;
    const app = await started(words, {}, memoryAppStore(), { policy: signedIn(words, () => access) });
    const created = await app.open(words.plain, 'P-1', 'CASE-1');
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json<{ investigation: { id: string } }>().investigation;
    const says = async () => investigationResponseSchema.parse((await app.read(id)).json()).accessChanged ?? false;
    expect(await says()).toBe(false);
    access = { ...WIDE, ...narrower, grants: 2 };
    expect(await says()).toBe(true);
    await app.app.close();
  });
});
