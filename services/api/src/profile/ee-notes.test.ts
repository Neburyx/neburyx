import { rmSync } from 'node:fs';
import { communityDecision, aiNotesResponseSchema, copyToNotesResponseSchema, type AuditSink, type CaseSummarizer, type ProfileExtension } from '@neburyx/contracts';
import { createCopyToNotesRoute, createReadAiNotesRoute, sealToken } from '@neburyx/ee-ask';
import { afterAll, describe, expect, it } from 'vitest';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { derivedRef, el, endIdsOf, exportWebRoot, SAME_GADGET_RULE, sameGadgetChain, startExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const STORED: AuditSink = { record: async () => undefined };
const keys = { current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 9) } };
const extension: ProfileExtension = { name: 'notes', routeGroups: [{ routes: [createCopyToNotesRoute({ tokenKeys: () => keys, durable: () => STORED }), createReadAiNotesRoute({ maxRefs: () => 300, durable: () => STORED })] }] };
const summarizer: CaseSummarizer = { maxElements: 300, availability: () => ({ available: true }), summarize: async () => ({ status: 'timeLimit', calls: 1 }) };
const OTHER_PERSON = '0192f000-0000-7000-8000-0000000000bb';
const W1 = el('widget', 'W-1');
const W2 = el('widget', 'W-2');

async function rigOf(personId: string | undefined, options: ExportRigOptions = {}) {
  const rig = await startExportRig({ extension, previewOn: true, caseSummarizer: summarizer, widgets: ['W-1', 'W-2'], principal: () => ({ role: 'investigator', ...(personId === undefined ? {} : { id: personId }) }), ...options });
  const investigation = await rig.open();
  return { rig, investigationId: investigation.id };
}

/** The sealed token of a draft the person generated: one sentence about both widgets, one about the second only. */
function tokenOf(investigationId: string, personId: string, over: { readonly now?: number; readonly policyVersion?: string; readonly generatedBy?: string } = {}): string {
  const placeholders = (names: readonly [string, typeof W1][]) => names.map(([name, ref]) => ({ name, descriptor: { kind: 'entity' as const, ref } }));
  return sealToken(
    keys,
    {
      investigationId,
      generatedBy: over.generatedBy ?? personId,
      policyVersion: over.policyVersion ?? 'none',
      modelRef: 'claude-sonnet-5-5',
      promptId: 'case-summary',
      promptVersion: '1',
      sentences: [{ text: 'Widget one is linked to widget two.', cites: ['n1', 'n2'] }, { text: 'Widget two is listed.', cites: ['n2'] }],
      inputRefs: [{ key: 'n1', kind: 'entity', ref: W1 }, { key: 'n2', kind: 'entity', ref: W2 }],
      propertyValuesSent: false,
      runId: '0192f000-0000-7000-8000-0000000000aa',
      mask: false,
      wordListVersion: 2,
      templates: [
        { storable: true, text: '‹widget#1› is linked to ‹widget#2›.', placeholders: placeholders([['‹widget#1›', W1], ['‹widget#2›', W2]]) },
        { storable: true, text: '‹widget#2› is listed.', placeholders: placeholders([['‹widget#2›', W2]]) },
      ],
    },
    over.now ?? Date.now(),
  );
}

type Rig = Awaited<ReturnType<typeof rigOf>>;
const copy = (h: Rig, token: string, version = 1, id = h.investigationId) => h.rig.app.inject({ method: 'POST', url: `/v1/investigations/${id}/draft/ai-notes`, payload: { summaryToken: token, version } });
const notes = (h: Rig, id = h.investigationId) => h.rig.app.inject({ url: `/v1/investigations/${id}/draft/ai-notes?mask=false` });
const textsOf = async (h: Rig): Promise<string[][]> => aiNotesResponseSchema.parse((await notes(h)).json()).entries.map((entry) => entry.sentences.map((sentence) => sentence.text));

describe('AI notes read by a second person', () => {
  it('shows each person the sentences their own access allows: a sentence citing an element they cannot see is omitted for them, without a message, and shown to the author', async () => {
    const author = await rigOf(undefined, { name: (id) => `Widget ${id}` });
    const second = await rigOf(OTHER_PERSON, { unexportableNode: 'W-2', name: (id) => `Widget ${id}` });
    expect((await copy(author, tokenOf(author.investigationId, LOCAL_IDENTITY.principal.id))).statusCode).toBe(200);
    expect((await copy(second, tokenOf(second.investigationId, OTHER_PERSON))).statusCode).toBe(200);
    expect(await textsOf(author)).toEqual([['Widget W-1 is linked to Widget W-2.', 'Widget W-2 is listed.']]);
    const theirs = await notes(second);
    expect(theirs.statusCode).toBe(200);
    const entries = aiNotesResponseSchema.parse(theirs.json()).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]?.sentences).toEqual([]);
    expect(theirs.body).not.toMatch(/removed|dropped|hidden from you/i);
    await author.rig.stop();
    await second.rig.stop();
  });

  it('answers not found for another person\'s investigation on the read, and ACCESS_DENIED on the copy', async () => {
    const author = await rigOf(undefined);
    const second = await rigOf(OTHER_PERSON);
    expect((await notes(author, second.investigationId)).statusCode).toBe(404);
    expect((await copy(author, tokenOf(second.investigationId, OTHER_PERSON), 1, second.investigationId)).statusCode).toBe(403);
    await author.rig.stop();
    await second.rig.stop();
  });
});

describe('two people on one application', () => {
  it('copies for the author, and answers a second person holding the author\'s token on the author\'s investigation as it answers an unknown ID, with the notes as they were', async () => {
    const second = { id: OTHER_PERSON, displayName: 'Second person', role: 'investigator' } as const;
    const principals = { resolve: async ({ cookie }: { readonly cookie: string | undefined }) => (cookie === 'who=second' ? second : LOCAL_IDENTITY.principal) };
    const rig = await startExportRig({ extension, previewOn: true, caseSummarizer: summarizer, widgets: ['W-1', 'W-2'], principals, name: (id) => `Widget ${id}` });
    const investigationId = (await rig.open()).id;
    const h = { rig, investigationId };
    const token = tokenOf(investigationId, LOCAL_IDENTITY.principal.id);
    expect((await copy(h, token)).statusCode).toBe(200);
    const before = await textsOf(h);
    const asSecond = async (id: string) => {
      const response = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${id}/draft/ai-notes`, headers: { cookie: 'who=second' }, payload: { summaryToken: token, version: 2 } });
      const { error } = response.json() as { error: Record<string, unknown> };
      return [response.statusCode, { ...error, traceId: undefined }];
    };
    const foreign = await asSecond(investigationId);
    expect(foreign).toEqual(await asSecond('0192f000-0000-7000-8000-00000000ffff'));
    expect(foreign[0]).toBe(403);
    expect(await textsOf(h)).toEqual(before);
    await rig.stop();
  });
});

describe('copy to notes refuses what it must, through the real mount, and stores nothing', () => {
  it.each([
    ['an expired token', (h: Rig) => tokenOf(h.investigationId, LOCAL_IDENTITY.principal.id, { now: Date.now() - 31 * 60 * 1000 })],
    ['another person\'s token', (h: Rig) => tokenOf(h.investigationId, LOCAL_IDENTITY.principal.id, { generatedBy: OTHER_PERSON })],
    ['a token for another investigation', (h: Rig) => tokenOf('0192f000-0000-7000-8000-0000000000c2', LOCAL_IDENTITY.principal.id)],
    ['a token of another policy version', (h: Rig) => tokenOf(h.investigationId, LOCAL_IDENTITY.principal.id, { policyVersion: 'p0' })],
  ])('refuses %s', async (_name, make) => {
    const h = await rigOf(undefined);
    const answer = await copy(h, make(h));
    expect(answer.statusCode).toBe(403);
    expect(await textsOf(h)).toEqual([]);
    await h.rig.stop();
  });

  it('copies once for a token: a second copy answers that it was copied before, and the stored notes hold one entry', async () => {
    const h = await rigOf(undefined);
    const token = tokenOf(h.investigationId, LOCAL_IDENTITY.principal.id);
    const first = copyToNotesResponseSchema.parse((await copy(h, token)).json());
    const again = copyToNotesResponseSchema.parse((await copy(h, token, first.version)).json());
    expect(first).toMatchObject({ copied: 2, notCopied: 0, alreadyCopied: false });
    expect(again).toMatchObject({ copied: 0, notCopied: 0, alreadyCopied: true, version: first.version });
    expect(await textsOf(h)).toHaveLength(1);
    await h.rig.stop();
  });

  it('stores nothing when nobody copies: reading the notes before and after a token is made shows an empty list', async () => {
    const h = await rigOf(undefined);
    tokenOf(h.investigationId, LOCAL_IDENTITY.principal.id);
    expect(await textsOf(h)).toEqual([]);
    await h.rig.stop();
  });
});

describe('AI notes of a source that cannot be read', () => {
  async function held() {
    const source: { fails: 'unavailable' | 'timeout' | 'audit' | undefined; reads: number } = { fails: undefined, reads: 0 };
    const rig = await startExportRig({
      extension,
      previewOn: true,
      caseSummarizer: summarizer,
      widgets: ['W-1', 'W-2'],
      name: (id) => `Widget ${id}`,
      failAudit: () => source.fails === 'audit',
      answer: (call) => {
        if (!call.templateId.startsWith('entity-load')) return undefined;
        source.reads += 1;
        if (source.fails === 'unavailable') return { status: 'unavailable', reason: 'unreachable' };
        return source.fails === 'timeout' ? { status: 'timeout' } : undefined;
      },
    });
    const h = { rig, investigationId: (await rig.open()).id };
    expect((await copy(h, tokenOf(h.investigationId, LOCAL_IDENTITY.principal.id))).statusCode).toBe(200);
    return { h, source, before: await textsOf(h) };
  }

  it.each([
    ['unavailable', 503, 'SOURCE_UNAVAILABLE'],
    ['timeout', 504, 'QUERY_TIMEOUT'],
    ['audit', 503, 'AUDIT_UNAVAILABLE'],
  ] as const)('sends no sentence where the read is %s, and keeps the stored notes', async (fails, status, code) => {
    const { h, source, before } = await held();
    source.fails = fails;
    const answer = await notes(h);
    expect([answer.statusCode, answer.json<{ error: { code: string } }>().error.code]).toEqual([status, code]);
    expect(answer.body).not.toMatch(/Widget W-[12] is/);
    source.fails = undefined;
    expect(await textsOf(h)).toEqual(before);
    await h.rig.stop();
  });

  it.each([
    ['re-pointed', { sourceIdentityHash: 'another-database' }, 409, 'CONFLICT'],
    ['removed', { sourceId: 'gone' }, 409, 'CONFLICT'],
  ])('sends no sentence of a source since %s and reads nothing of what stands there now', async (_name, change, status, code) => {
    const { h, source } = await held();
    Object.assign(h.rig.store.investigations[0] as object, change);
    const reads = source.reads;
    const answer = await notes(h);
    expect([answer.statusCode, answer.json<{ error: { code: string } }>().error.code]).toEqual([status, code]);
    expect(answer.body).not.toMatch(/Widget W-[12] is|sentences/);
    expect(source.reads).toBe(reads);
    await h.rig.stop();
  });
});

describe('AI notes read by a person something is hidden from', () => {
  const UNDER = 'investigator.g1.s0.m0';
  const policy = {
    authorizeSource: () => Promise.resolve({ allowed: true as const }),
    decidePerson: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: 'investigator.g1' }),
    decideSource: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, restrictedEntityTypes: ['gadget'], policyVersion: UNDER }),
  };

  it('are rebuilt through the mounted route with their sentences and no coverage line', async () => {
    const rig = await startExportRig({ extension, previewOn: true, caseSummarizer: summarizer, widgets: ['W-1', 'W-2'], name: (id) => `Widget ${id}`, policy, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set<string>() }) });
    const h = { rig, investigationId: (await rig.open()).id };
    expect((await copy(h, tokenOf(h.investigationId, LOCAL_IDENTITY.principal.id, { policyVersion: UNDER }))).statusCode).toBe(200);
    const read = aiNotesResponseSchema.parse((await notes(h)).json());
    expect(read.entries.map((entry) => entry.sentences.length)).toEqual([2]);
    expect(read.entries[0]).not.toHaveProperty('coverage');
    await rig.stop();
  });
});

describe('AI notes read by a person a type is hidden from', () => {
  const PART = el('gadget', 'GT-1');
  const THROUGH_PART = derivedRef('same-gadget', 'W-1', 'W-2');
  const source: ExportRigOptions = {
    policy: restrictingPolicy({ [OTHER_PERSON]: { entityTypes: ['gadget'] } }),
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']) }),
    derived: [SAME_GADGET_RULE],
    answer: (call) => (call.templateId === 'derived-edge-support' ? Promise.resolve({ status: 'rows', rows: [sameGadgetChain(endIdsOf(call)[0] ?? '', endIdsOf(call)[1] ?? '')] }) : undefined),
  };

  /** A note of three sentences that hold no title to resolve, so only what each cites decides whether it is shown: an element of the type, a derived link through it, and a widget. */
  const noteOf = (investigationId: string, personId: string): string => {
    const cited = [['n1', 'entity', W1], ['n2', 'entity', PART], ['r1', 'relationship', THROUGH_PART]] as const;
    const sentences = [['W-1 has one part.', 'n2'], ['W-1 and W-2 share a part.', 'r1'], ['W-1 is listed.', 'n1']] as const;
    return sealToken(
      keys,
      {
        investigationId,
        generatedBy: personId,
        policyVersion: 'none',
        modelRef: 'claude-sonnet-5-5',
        promptId: 'case-summary',
        promptVersion: '1',
        sentences: sentences.map(([text, cite]) => ({ text, cites: [cite] })),
        inputRefs: cited.map(([key, kind, ref]) => ({ key, kind, ref })),
        propertyValuesSent: false,
        runId: '0192f000-0000-7000-8000-0000000000aa',
        mask: false,
        wordListVersion: 2,
        templates: sentences.map(([text]) => ({ storable: true as const, text, placeholders: [] })),
      },
      Date.now(),
    );
  };

  async function readBy(personId: string | undefined) {
    const holder = await rigOf(personId, source);
    expect((await copy(holder, noteOf(holder.investigationId, personId ?? LOCAL_IDENTITY.principal.id))).statusCode).toBe(200);
    const response = await notes(holder);
    expect(response.statusCode).toBe(200);
    const [entry] = aiNotesResponseSchema.parse(response.json()).entries;
    await holder.rig.stop();
    return { body: response.body, texts: entry?.sentences.map((sentence) => sentence.text), coverage: entry?.coverage };
  }

  it('leaves out each sentence that cites an element of the type, and holds no name or value of it', async () => {
    const [author, restricted] = [await readBy(undefined), await readBy(OTHER_PERSON)];
    expect(author.texts).toContain('W-1 has one part.');
    expect(restricted.texts).not.toContain('W-1 has one part.');
    expect(restricted.body).not.toMatch(/gadget|made_from|GT-1/i);
  });

  it('leaves out a sentence that cites a derived link through the type', async () => {
    const [author, restricted] = [await readBy(undefined), await readBy(OTHER_PERSON)];
    expect(author.texts).toContain('W-1 and W-2 share a part.');
    expect(restricted.texts).toEqual(['W-1 is listed.']);
  });

  it('counts for each person only the elements of the note they may see', async () => {
    const [author, restricted] = [await readBy(undefined), await readBy(OTHER_PERSON)];
    expect(author.coverage).toBe('3 of 3 elements this summary was made from are shown to you');
    // an element of a hidden type is as one the mapping does not declare: the count leaves it out, and says nothing of access
    expect(restricted.coverage).toBe('1 of 3 elements this summary was made from are shown to you');
  });
});
