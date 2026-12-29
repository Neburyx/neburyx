import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ExtensionRefusal, copyToNotesResponseSchema, storedAiNotesEntrySchema, type AiNotesCapability, type AuditEvent, type AuditSink, type CopyToNotesResponse, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createCopyToNotesRoute } from './copy-route.js';
import { COPY_REPLY_FIELDS } from './notes-classification.js';
import type { NotesTemplate } from './notes-convert.js';
import { sealToken, TOKEN_LIFETIME_MS, type SealInput } from './token.js';
import type { TokenKeys } from './token-keys.js';

/** A version a decision on a source gives. */
const VERSION = 'investigator.g1.s0.m1';

const KEYS: TokenKeys = { current: { kid: 'cur00001', bytes: Buffer.alloc(32, 1) }, previous: undefined };
const ME = 'person-1';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000c1';
const RUN = '0192f000-0000-7000-8000-0000000000aa';
const NOW = 1_800_000_000_000;
const SAVE = { state: 'unsaved', savedAt: null } as const;

const plain = (text: string): NotesTemplate => ({ storable: true, text, placeholders: [] });
const refused = (): NotesTemplate => ({ storable: false, reason: 'unlisted-word' });

function input(over: Partial<SealInput> = {}): SealInput {
  return {
    investigationId: INVESTIGATION,
    generatedBy: ME,
    policyVersion: VERSION,
    modelRef: 'claude-sonnet-5-5',
    promptId: 'case-summary',
    promptVersion: '1',
    sentences: [
      { text: 'The record is linked to the same source.', cites: ['n1'] },
      { text: 'The record names Weldinum.', cites: ['n1'] },
    ],
    inputRefs: [{ key: 'n1', kind: 'entity', ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } }],
    propertyValuesSent: false,
    runId: RUN,
    mask: false,
    wordListVersion: 2,
    templates: [plain('The record is linked to the same source.'), refused()],
    ...over,
  };
}

interface Rig {
  readonly appended: Parameters<AiNotesCapability['append']>[0][];
  readonly events: AuditEvent[];
  /** The events the durable writer was handed, whether it stored them or not. */
  readonly attempts: AuditEvent[];
  /** What happened, in order: the attempt, the append and the queued outcome event. */
  readonly order: string[];
  readonly route: ReturnType<typeof createCopyToNotesRoute>;
  request(token: string, over?: Partial<ExtensionRequest>, version?: number): ExtensionRequest;
}

function rig(options: { readonly stored?: Set<string>; readonly failAppend?: unknown; readonly failAudit?: boolean; readonly failCanWrite?: unknown; readonly writer?: 'stores' | 'rejects' | 'held' | 'none' } = {}): Rig {
  const appended: Parameters<AiNotesCapability['append']>[0][] = [];
  const events: AuditEvent[] = [];
  const attempts: AuditEvent[] = [];
  const order: string[] = [];
  const stored = options.stored ?? new Set<string>();
  let version = 1;
  const aiNotes: AiNotesCapability = {
    async append(call) {
      order.push('append');
      if (options.failAppend !== undefined) throw options.failAppend;
      if (stored.has(call.entry.tokenId)) return { outcome: 'already-stored', version, save: SAVE };
      appended.push(call);
      stored.add(call.entry.tokenId);
      version += 1;
      return { outcome: 'appended', version, save: SAVE };
    },
    async canWrite() {
      if (options.failCanWrite !== undefined) throw options.failCanWrite;
    },
    async read() {
      return { entries: [], version, save: SAVE };
    },
  };
  const durable: AuditSink = {
    record: async (event) => {
      attempts.push(event);
      if (options.writer === 'rejects') throw new Error('down');
      if (options.writer === 'held') return new Promise<void>(() => undefined);
      order.push('attempt');
    },
  };
  return {
    appended,
    events,
    attempts,
    order,
    route: createCopyToNotesRoute({ tokenKeys: () => KEYS, durable: () => (options.writer === 'none' ? undefined : durable) }),
    request: (token, over = {}, bodyVersion = 1) => ({
      principalId: ME,
      principalRole: 'investigator',
      previewOn: true,
      traceId: 'tr-1',
      audit: { record: async (event) => (options.failAudit === true ? Promise.reject(new Error('down')) : void (events.push(event), order.push('queued'))) },
      body: { summaryToken: token, version: bodyVersion },
      askClassifier: { availability: () => ({ available: false, reason: 'x' }), classify: async () => ({ status: 'failed' }) } as never,
      caseSummarizer: { maxElements: 300, availability: () => ({ available: true }), summarize: async () => ({ status: 'timeLimit', calls: 1 }) },
      policyVersion: () => Promise.resolve(VERSION),
      policyMasks: async () => false,
      signal: new AbortController().signal,
      investigation: { id: INVESTIGATION, sourceId: 'demo' },
      aiNotes,
      ...over,
    }),
  };
}

const STORED: AuditSink = { record: async () => undefined };
const route = createCopyToNotesRoute({ tokenKeys: () => KEYS, durable: () => STORED });
const call = (request: ExtensionRequest): Promise<unknown> => route.handler(request);
const callOn = (h: Rig, request: ExtensionRequest): Promise<unknown> => h.route.handler(request);
const sealed = (over: Partial<SealInput> = {}, at = Date.now()): string => sealToken(KEYS, input(over), at);

describe('copy to notes', () => {
  it('refuses a draft made without the mask to a person the policy masks, and copies one made with it', async () => {
    const h = rig();
    const masks = { policyMasks: async () => true };
    await expect(callOn(h, h.request(sealed(), masks))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(h.appended).toEqual([]);
    await expect(callOn(h, h.request(sealed({ mask: true }), masks))).resolves.toBeDefined();
  });

  it.each([false, true])('records one denied event for a copy refused for its token, its person, the mask or a lost right, and answers the same with the event writer failing: %s', async (failAudit) => {
    const refusals = [
      ['a token of another person', {}, sealed({ generatedBy: 'someone-else' }), {}],
      ['no decision on the source', {}, sealed(), { policyVersion: () => Promise.reject(new Error('no decision')) }],
      ['a draft made without the mask', {}, sealed(), { policyMasks: async () => true }],
      ['a right lost before the append', { failAppend: { code: 'ACCESS_DENIED' } }, sealed(), {}],
    ] as const;
    for (const [name, options, token, over] of refusals) {
      const h = rig({ ...options, failAudit });
      await expect(callOn(h, h.request(token, over)), name).rejects.toMatchObject({ name: 'ExtensionRefusal', code: 'ACCESS_DENIED' });
      expect(h.events, name).toEqual(failAudit ? [] : [{ actorId: ME, actorRole: 'investigator', action: 'ai.case-summary.copied', result: 'denied', sourceId: 'demo', investigationId: INVESTIGATION, traceId: 'tr-1' }]);
    }
  });

  it.each([
    ['says the source is lost', async () => false, 'denied'],
    ['throws', () => Promise.reject(new Error('the policy is down')), 'failed'],
  ])('records a copy with no version of the source, when the check of the source %s', async (_name, sourceReadable, result) => {
    const h = rig();
    await expect(callOn(h, h.request(sealed(), { policyVersion: () => Promise.reject(new Error('no decision')), sourceReadable }))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(h.events.map((event) => event.result)).toEqual([result]);
  });

  it('passes on a failure of the type rules met by the check of the source, recorded as failed and never as a refusal of the person', async () => {
    const h = rig();
    const rules = Object.assign(new Error('the rules could not be read'), { rulesFailure: 'unread' });
    await expect(callOn(h, h.request(sealed(), { policyVersion: () => Promise.reject(new Error('no decision')), sourceReadable: () => Promise.reject(rules) }))).rejects.toBe(rules);
    expect(h.events.map((event) => event.result)).toEqual(['failed']);
  });

  it('is a fault, recorded as failed and never as denied, where the policy could not answer for the version', async () => {
    const h = rig();
    const fault = Object.assign(new Error('the policy could not answer'), { code: 'INTERNAL_ERROR' });
    await expect(callOn(h, h.request(sealed(), { policyVersion: () => Promise.reject(fault), sourceReadable: async () => true }))).rejects.toBe(fault);
    expect(h.events.map((event) => event.result)).toEqual(['failed']);
    expect(h.appended).toEqual([]);
  });

  it('stores the sentences the token says are storable, with what the entry needs, and answers the counts, version and save state', async () => {
    const h = rig();
    const answer = (await call(h.request(sealed()))) as CopyToNotesResponse;
    expect(answer).toEqual({ copied: 1, notCopied: 1, alreadyCopied: false, version: 2, save: SAVE });
    const [only] = h.appended;
    expect(only).toMatchObject({ investigationId: INVESTIGATION, expectedVersion: 1, maxRefs: 300 });
    expect(only?.entry).toMatchObject({ generatedBy: ME, modelRef: 'claude-sonnet-5-5', promptId: 'case-summary', promptVersion: '1', wordListVersion: 2, label: 'AI-drafted', sentences: [{ text: 'The record is linked to the same source.', placeholders: [], cites: [{ key: 'n1', kind: 'entity' }] }] });
    expect(only?.entry.inputRefs).toHaveLength(1);
    expect(JSON.stringify(only?.entry)).not.toContain('Weldinum');
  });

  it('keeps the policy version of a signed-in person with the entry, and none where no sign-in resolved the person', async () => {
    const signedIn = rig();
    await callOn(signedIn, signedIn.request(sealed({ policyVersion: 'investigator.g2.s0.m0' }), { policyVersion: () => Promise.resolve('investigator.g2.s0.m0') }));
    expect(storedAiNotesEntrySchema.parse(signedIn.appended[0]?.entry).policyVersion).toBe('investigator.g2.s0.m0');
    const unsigned = rig();
    await callOn(unsigned, unsigned.request(sealed({ policyVersion: 'none' }), { policyVersion: () => Promise.resolve('none') }));
    expect(storedAiNotesEntrySchema.parse(unsigned.appended[0]?.entry)).not.toHaveProperty('policyVersion');
  });

  it('stores a sentence whose model repeated one cite 51 times with that cite once, so the entry reads back', async () => {
    const h = rig();
    const repeated = Array.from({ length: 51 }, () => 'n1');
    await call(h.request(sealed({ sentences: [{ text: 'The record is linked to the same source.', cites: repeated }, { text: 'The record names Weldinum.', cites: ['n1'] }] })));
    const [only] = h.appended;
    const entry = storedAiNotesEntrySchema.parse(only?.entry);
    expect(entry.sentences[0]?.cites).toHaveLength(1);
  });

  it('answers a second copy of the same token as already copied and stores nothing, with the current version and save state', async () => {
    const h = rig();
    const token = sealed();
    await call(h.request(token));
    const again = await call(h.request(token, {}, 1));
    expect(again).toEqual({ copied: 0, notCopied: 0, alreadyCopied: true, version: 2, save: SAVE });
    expect(h.appended).toHaveLength(1);
  });

  it('stores nothing when no sentence is storable and answers the version and save state as they are', async () => {
    const h = rig();
    const answer = await call(h.request(sealed({ templates: [refused(), refused()] })));
    expect(answer).toEqual({ copied: 0, notCopied: 2, alreadyCopied: false, version: 1, save: SAVE });
    expect(h.appended).toEqual([]);
  });

  it('checks that the investigation may be written even when no sentence is storable, and refuses as a copy that stores does', async () => {
    const closed = rig({ failCanWrite: Object.assign(new Error('closed'), { code: 'CONFLICT' }) });
    await expect(call(closed.request(sealed({ templates: [refused(), refused()] })))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    const gone = rig({ failCanWrite: Object.assign(new Error('gone'), { code: 'NOT_FOUND' }) });
    await expect(call(gone.request(sealed({ templates: [refused(), refused()] })))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
  });

  it.each([
    ['closed', Object.assign(new Error('closed'), { code: 'CONFLICT', details: { reason: 'investigation-read-only', status: 'closed' } }), ['refused']],
    ['over a source that changed', Object.assign(new Error('changed'), { code: 'CONFLICT', details: { reason: 'source-changed', sourceState: 'repointed' } }), ['denied']],
    ['no longer granted', Object.assign(new Error('denied'), { code: 'ACCESS_DENIED' }), ['denied']],
    ['not there, which the application records where a grant was lost', Object.assign(new Error('gone'), { code: 'NOT_FOUND' }), []],
  ])('records a copy into an investigation that is %s by the reason it was turned away', async (_name, failAppend, results) => {
    const h = rig({ failAppend });
    await expect(callOn(h, h.request(sealed()))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(h.events.map((event) => event.result)).toEqual(results);
  });

  it('stores the storable sentences of a summary whose generation sent property values, and not the others', async () => {
    const h = rig();
    const answer = await call(h.request(sealed({ propertyValuesSent: true })));
    expect(answer).toMatchObject({ copied: 1, notCopied: 1 });
  });

  it.each([
    ['expired', () => sealed({}, Date.now() - TOKEN_LIFETIME_MS - 1)],
    ['another person\'s', () => sealed({ generatedBy: 'someone-else' })],
    ['for another investigation', () => sealed({ investigationId: '0192f000-0000-7000-8000-0000000000c2' })],
    ['from another policy version', () => sealed({ policyVersion: 'p0' })],
    ['under another word list version', () => sealed({ wordListVersion: 1 })],
    ['altered', () => `${sealed().slice(0, -3)}AAA`],
    ['not a token', () => 'nonsense'],
  ])('refuses a token that is %s with ACCESS_DENIED and stores nothing', async (_name, make) => {
    const h = rig();
    const outcome = await call(h.request(make())).then((answered) => ({ answered }), (refused: unknown) => refused);
    expect(outcome).toMatchObject({ code: 'ACCESS_DENIED' });
    expect(h.appended).toEqual([]);
  });

  it('refuses with ACCESS_DENIED and stores nothing when the policy version cannot be resolved, also for a draft made under none', async () => {
    const h = rig();
    const unresolved = { policyVersion: () => Promise.reject(new Error('no decision')) };
    for (const token of [sealed(), sealed({ policyVersion: 'none' })]) await expect(call(h.request(token, unresolved))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    const { policyVersion: _absent, ...without } = h.request(sealed({ policyVersion: 'none' }));
    await expect(call(without)).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(h.appended).toEqual([]);
  });

  it('appends nothing for a viewer, by the role itself', async () => {
    const h = rig();
    const refusal = await call(h.request(sealed(), { principalRole: 'viewer' })).then(() => undefined, (error: unknown) => error);
    expect((refusal as { code?: string } | undefined)?.code).toBe('ACCESS_DENIED');
    expect(h.appended).toEqual([]);
  });

  it('refuses a viewer, an unavailable summary and a missing capability with ACCESS_DENIED', async () => {
    const h = rig();
    await expect(call(h.request(sealed(), { principalRole: 'viewer' }))).rejects.toBeInstanceOf(ExtensionRefusal);
    await expect(call(h.request(sealed(), { caseSummarizer: { maxElements: 300, availability: () => ({ available: false, reason: 'no' }), summarize: async () => ({ status: 'timeLimit', calls: 1 }) } }))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    const { aiNotes: _gone, ...without } = h.request(sealed());
    await expect(call(without)).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(h.appended).toEqual([]);
  });

  it.each([['NOT_FOUND'], ['CONFLICT'], ['ACCESS_DENIED']])('gives the refusal of the capability %s as ACCESS_DENIED', async (code) => {
    const h = rig({ failAppend: Object.assign(new Error(code), { code }) });
    await expect(call(h.request(sealed()))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
  });

  it.each([['CONFLICTED_VIEW_VERSION'], ['INVALID_REQUEST'], ['INTERNAL_ERROR']])('lets %s pass as the application gave it', async (code) => {
    const failure = Object.assign(new Error(code), { code });
    const h = rig({ failAppend: failure });
    await expect(call(h.request(sealed()))).rejects.toBe(failure);
  });

  it('writes an audit event with the run and the counts and no text, and still answers the copy when it cannot be written', async () => {
    const h = rig();
    await call(h.request(sealed()));
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ action: 'ai.case-summary.copied', result: 'success', sourceId: 'demo', detail: { notes: { runId: RUN, copied: 1, notCopied: 1, alreadyCopied: false } } });
    expect(JSON.stringify(h.events[0])).not.toContain('linked to the same');
    const down = rig({ failAudit: true });
    expect(await call(down.request(sealed()))).toMatchObject({ copied: 1, notCopied: 1, alreadyCopied: false });
  });

  it('stores nothing when a summary is only generated: the route is the only writer', () => {
    const h = rig();
    sealed();
    expect(h.appended).toEqual([]);
  });
});

describe('the attempt event of a copy', () => {
  it.each([['rejects'], ['none']] as const)('refuses the copy with AUDIT_UNAVAILABLE and writes nothing when the durable writer %s', async (writer) => {
    const h = rig({ writer });
    await expect(callOn(h, h.request(sealed()))).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(h.order).toEqual([]);
    expect(h.appended).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it('leaves the draft and its version unchanged when the writer is down: a read back shows the same version and no entry', async () => {
    const h = rig({ writer: 'rejects' });
    const token = sealed();
    await expect(callOn(h, h.request(token))).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    const { aiNotes } = h.request(token);
    expect(await aiNotes?.read(INVESTIGATION)).toEqual({ entries: [], version: 1, save: SAVE });
  });

  it('refuses a copy with nothing to append the same way, because every call writes its attempt first', async () => {
    const h = rig({ writer: 'rejects' });
    await expect(callOn(h, h.request(sealed({ templates: [refused(), refused()] })))).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    const again = rig({ writer: 'rejects' });
    const token = sealed();
    await call(again.request(token));
    await expect(callOn(again, again.request(token))).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it('releases no reply while the acknowledgement of the attempt is held, and appends nothing', async () => {
    const h = rig({ writer: 'held' });
    const settled = vi.fn();
    void callOn(h, h.request(sealed())).then(settled, settled);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.attempts).toHaveLength(1);
    expect(settled).not.toHaveBeenCalled();
    expect(h.appended).toEqual([]);
    expect(h.order).toEqual([]);
  });

  it('writes the attempt before the append and the queued outcome after it, on a detail-free event with no count', async () => {
    const h = rig();
    await callOn(h, h.request(sealed()));
    expect(h.order).toEqual(['attempt', 'append', 'queued']);
    expect(h.attempts).toEqual([{ actorId: ME, actorRole: 'investigator', action: 'ai.case-summary.copy_attempted', result: 'success', sourceId: 'demo', investigationId: INVESTIGATION, traceId: 'tr-1' }]);
    expect(h.attempts[0]).not.toHaveProperty('detail');
    expect(h.events.map((event) => event.action)).toEqual(['ai.case-summary.copied']);
  });

  it('writes the attempt for a copy with nothing to append and for a second copy of the same token', async () => {
    const h = rig();
    await callOn(h, h.request(sealed({ templates: [refused(), refused()] })));
    const token = sealed();
    await callOn(h, h.request(token));
    await callOn(h, h.request(token));
    expect(h.attempts.map((event) => event.action)).toEqual(['ai.case-summary.copy_attempted', 'ai.case-summary.copy_attempted', 'ai.case-summary.copy_attempted']);
  });

  it('leaves the attempt row only when the append fails after it, with the failure the route gave before and no outcome event', async () => {
    const failure = Object.assign(new Error('CONFLICTED_VIEW_VERSION'), { code: 'CONFLICTED_VIEW_VERSION' });
    const h = rig({ failAppend: failure });
    await expect(callOn(h, h.request(sealed()))).rejects.toBe(failure);
    expect(h.order).toEqual(['attempt', 'append']);
    expect(h.attempts).toHaveLength(1);
    expect(h.events).toEqual([]);
    expect(h.appended).toEqual([]);
  });

  it('refuses a token that does not open before any attempt is written', async () => {
    const h = rig();
    await expect(callOn(h, h.request('nonsense'))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(h.attempts).toEqual([]);
  });

  it('classifies the reply: it holds exactly the listed fields, and no sentence, citation or model name', async () => {
    expect(Object.keys(copyToNotesResponseSchema.shape)).toEqual([...COPY_REPLY_FIELDS]);
    const h = rig();
    const answer = await callOn(h, h.request(sealed()));
    expect(Object.keys(answer as object).sort()).toEqual([...COPY_REPLY_FIELDS].sort());
    expect(JSON.stringify(answer)).not.toMatch(/linked to the same|claude-sonnet|cites/);
    const nothing = await callOn(h, h.request(sealed({ templates: [refused(), refused()] })));
    expect(Object.keys(nothing as object).sort()).toEqual([...COPY_REPLY_FIELDS].sort());
  });
});

describe('what the copy reads', () => {
  it('copies the same whatever the source holds now, because it reads only the token: it needs no reader of elements', async () => {
    const h = rig();
    const request = h.request(sealed());
    expect(request).not.toHaveProperty('readElements');
    expect(await call(request)).toMatchObject({ copied: 1 });
  });

  it('does not import the store of the stored runs, which no route reads', () => {
    const source = readFileSync(fileURLToPath(new URL('./copy-route.ts', import.meta.url)), 'utf8');
    expect(source).not.toMatch(/run-store|RunStore/);
  });
});
