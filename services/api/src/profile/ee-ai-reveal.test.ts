import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { agentRunStartResponseSchema, aiNotesResponseSchema, askAnswerSchema, entityViewKey, summaryResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { FILE_QUERY_ID } from '../gate/file-query.js';
import { SENSITIVE_ACCESS_ACTION } from '../masking/reveal.js';
import type { AuditEvent, AuditSink, Principal } from '../seams/seams.js';
import { DONE, ROUTE_TO_W1, SUMMARY } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig, type DeliveryRigOptions } from '../testing/ai-delivery-rig.js';
import { el, exportWebRoot, widget as widgetRow } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { grantedOn, revealingPolicy } from '../testing/masking-policy.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

/** The name each widget holds, unlike any text the scripted model writes. */
const VALUE = 'Zed Marker';

/** A supported sentence that holds no value, so it stands whether the turn saw the values or not. */
const ANSWER_TEXT = 'Widget W-1 is listed.';
const ANSWER = JSON.stringify({ sentences: [{ text: ANSWER_TEXT, cites: ['r1'] }] });

const HOLDER = { ...LOCAL_PRINCIPAL, ...grantedOn(true) };
const WITHOUT = { ...LOCAL_PRINCIPAL, ...grantedOn(false) };
/** The grant is on another source of the same application only. */
const ELSEWHERE: Principal = { ...WITHOUT, grants: [{ sourceId: 'demo', viewSensitive: false }, { sourceId: 'second', viewSensitive: true }] };

/** The application with the AI features, one investigation of `demo` in it, and one person the test can change while a request runs. */
async function started(first: Principal = HOLDER, agent = false, secondSource = false, more: Partial<DeliveryRigOptions> = {}) {
  const person = { now: first };
  const events: AuditEvent[] = [];
  const hooks: { fails: string | undefined; onStored: (event: AuditEvent) => void } = { fails: undefined, onStored: () => undefined };
  const sink: AuditSink = {
    record: (event) => {
      if (event.action === hooks.fails) return Promise.reject(new Error('the store is down'));
      events.push(event);
      hooks.onStored(event);
      return Promise.resolve();
    },
  };
  const rig = await startDeliveryRig(
    { sink },
    { policy: revealingPolicy(), principals: { resolve: () => Promise.resolve(person.now), current: () => Promise.resolve(person.now), again: () => Promise.resolve(person.now) }, auditMember: sink, name: (id) => `${VALUE} ${id}`, ...(agent ? { agent: true } : {}), ...(secondSource ? { secondSource: true } : {}), ...more },
  );
  const sentToModel = (): boolean => rig.stub.bodies.some((body) => body.includes(VALUE));
  const reveals = (): readonly string[] => events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION).map((event) => event.result);
  return { rig, person, events, hooks, sentToModel, reveals };
}
type Rig = Awaited<ReturnType<typeof started>>;
const withheld = ({ events }: Rig): readonly AuditEvent[] => events.filter((event) => event.action === 'request.withheld');

const turn = ({ rig }: Rig, over: Record<string, unknown> = {}, stream = false) => {
  rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
  return rig.turn('Which accounts are shown?', over, stream);
};
const ask = ({ rig }: Rig, over: Record<string, unknown> = {}) => {
  rig.stub.script('{"intent":"widgetById","entities":{"id":"W-1"}}', ANSWER);
  return rig.post('/v1/ask', { sourceId: 'demo', question: 'Which widget is W-1?', ...over });
};

describe.each([
  ['an assistant turn', (held: Rig, over: Record<string, unknown>) => turn(held, over)],
  ['a question to Ask', (held: Rig, over: Record<string, unknown>) => ask(held, over)],
])('%s', (_name, send) => {
  it('works from the values for a person who may reveal and asks for them, after the event', async () => {
    const held = await started();
    const answer = await send(held, { mask: false });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(held.sentToModel() || answer.body.includes(VALUE)).toBe(true);
    expect(held.reveals()).toEqual(['success']);
    await held.rig.stop();
  });

  it.each([
    ['a person who may reveal and asks for nothing', HOLDER, {}],
    ['a person without the grant', WITHOUT, { mask: false }],
    ['a person whose grant is on another source', ELSEWHERE, { mask: false }],
  ])('works masked for %s', async (_case, person, over) => {
    const held = await started(person);
    const answer = await send(held, over);
    expect(answer.body).not.toContain(VALUE);
    expect(held.sentToModel()).toBe(false);
    expect(held.reveals()).not.toContain('success');
    await held.rig.stop();
  });

  it('sends the model and the person nothing when the event of the reveal cannot be stored', async () => {
    const held = await started();
    held.hooks.fails = SENSITIVE_ACCESS_ACTION;
    const answer = await send(held, { mask: false });
    expect(answer.statusCode).toBe(503);
    expect(held.rig.stub.bodies).toEqual([]);
    await held.rig.stop();
  });

  it('is refused at delivery when the grant was withdrawn while it ran', async () => {
    const held = await started();
    held.hooks.onStored = (event) => {
      if (event.action === 'assistant.turn.closed' || event.action === 'ask.question') held.person.now = WITHOUT;
    };
    const answer = await send(held, { mask: false });
    expect(answer.statusCode, answer.body).toBe(403);
    expect(answer.body).not.toContain(VALUE);
    expect(answer.body).not.toContain(ANSWER_TEXT);
    expect(withheld(held)).toEqual([expect.objectContaining({ result: 'denied', sourceId: 'demo' })]);
    await held.rig.stop();
  });
});

describe('a streamed assistant turn under a reveal', () => {
  it('ends with a refusal and sends nothing more once the grant is withdrawn between two parts', async () => {
    const held = await started();
    let parts = 0;
    held.hooks.onStored = (event) => {
      if (event.action === 'assistant.turn.part' && (parts += 1) === 2) held.person.now = WITHOUT;
    };
    const answer = await turn(held, { mask: false }, true);
    const lines = answer.body.trim().split('\n').map((line) => JSON.parse(line) as { readonly event: string; readonly code?: string });
    expect(lines.at(-1)).toMatchObject({ event: 'error', code: 'ACCESS_DENIED' });
    expect(withheld(held)).toEqual([expect.objectContaining({ result: 'denied', sourceId: 'demo' })]);
    expect(lines.filter((line) => line.event === 'answer')).toEqual([]);
    expect(lines.length).toBeGreaterThan(1);
    await held.rig.stop();
  });

  it('is given whole while the grant stands, so the refusal above can fail', async () => {
    const held = await started();
    const answer = await turn(held, { mask: false }, true);
    expect(answer.body).toContain(ANSWER_TEXT);
    expect(answer.body).not.toContain('ACCESS_DENIED');
    await held.rig.stop();
  });
});

describe('a case summary under a reveal, its copy and what was kept', () => {
  const draft = async (held: Rig): Promise<string> => {
    held.rig.stub.script(SUMMARY);
    const body = summaryResponseSchema.parse((await held.rig.summary()).json());
    if (body.status !== 'ok') throw new Error('the summary was not drafted');
    return body.summaryToken;
  };

  it('is drafted from the values, copied and read back with mask=false, each after its event', async () => {
    const held = await started();
    const token = await draft(held);
    expect(held.sentToModel()).toBe(true);
    const copied = await held.rig.copy(token, 1, { mask: false });
    expect(copied.statusCode, copied.body).toBe(200);
    const notes = await held.rig.get(held.rig.notesUrl);
    expect(aiNotesResponseSchema.parse(notes.json()).entries).toHaveLength(1);
    expect(held.reveals()).toEqual(['success', 'success', 'success']);
    await held.rig.stop();
  });

  it('is not replayed to a person whose grant was withdrawn while the replay was put on record', async () => {
    const held = await started();
    held.rig.stub.script(SUMMARY);
    const first = await held.rig.summary('delivery-key-0000000000000001');
    expect(first.statusCode, first.body).toBe(200);
    const { summaryToken } = summaryResponseSchema.options[0].parse(first.json());
    let replayed = 0;
    held.hooks.onStored = (event) => {
      if (event.action !== 'request.replay') return;
      replayed += 1;
      held.person.now = WITHOUT;
    };
    const again = await held.rig.summary('delivery-key-0000000000000001');
    expect(replayed, again.body).toBe(1);
    expect(again.statusCode, again.body).toBe(403);
    expect(again.body).not.toContain(summaryToken);
    await held.rig.stop();
  });

  it('is not copied without mask=false, or by a person who may no longer reveal', async () => {
    const held = await started();
    const token = await draft(held);
    expect((await held.rig.copy(token, 1)).statusCode).toBe(403);
    held.person.now = WITHOUT;
    expect((await held.rig.copy(token, 1, { mask: false })).statusCode).toBe(403);
    await held.rig.stop();
  });

  it('gives the text of a turn made with values only to a read that asks for them', async () => {
    const held = await started();
    expect((await turn(held, { mask: false })).statusCode).toBe(200);
    await held.rig.threadWritten(1);
    expect((await held.rig.get(held.rig.threadUrl)).body).not.toContain(ANSWER_TEXT);
    expect((await held.rig.get(`${held.rig.threadUrl}?mask=false`)).body).toContain(ANSWER_TEXT);
    held.person.now = WITHOUT;
    expect((await held.rig.get(`${held.rig.threadUrl}?mask=false`)).body).not.toContain(ANSWER_TEXT);
    await held.rig.stop();
  });
});

describe('the checked list of a run, saved by a person with no grant on its source', () => {
  it('is refused, with nothing saved, for a person whose grant on the source is gone', async () => {
    // no sensitive-values grant before or after, so that only the grant on the source differs
    const held = await started(WITHOUT, true);
    const runs = `/v1/agent/investigations/${held.rig.investigationId}/runs`;
    const start = await held.rig.post(runs, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, { 'idempotency-key': `agent-grant-${randomUUID()}` });
    const { runId } = agentRunStartResponseSchema.parse(start.json());
    await vi.waitFor(async () => expect((await held.rig.get(`${runs}/${runId}`)).json()).not.toMatchObject({ state: 'running' }), { timeout: 5_000, interval: 10 });
    const save = () => held.rig.post(`/v1/investigations/${held.rig.investigationId}/checked-lists`, { runId });
    // the same version of the person's grants, with the grant on the source left out
    held.person.now = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: [] };
    const refused = await save();
    expect([refused.statusCode, refused.json()], 'the save once the grant is gone').toMatchObject([404, { error: { code: 'NOT_FOUND' } }]);
    expect(held.rig.savedListCalls).not.toContain('write');
    // with the grant back, the same run is saved: nothing but the grant refused it
    held.person.now = WITHOUT;
    const saved = await save();
    expect(saved.statusCode, saved.body).toBe(201);
    expect(held.rig.savedListCalls).toContain('write');
    await held.rig.stop();
  });
});

describe('the checked list of a run that read with values', () => {
  it('is saved and read again only by requests that ask for the values, each after its event', async () => {
    const held = await started(HOLDER, true);
    const runs = `/v1/agent/investigations/${held.rig.investigationId}/runs`;
    const start = await held.rig.post(runs, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })], mask: false }, { 'idempotency-key': `agent-reveal-${randomUUID()}` });
    expect(start.statusCode, start.body).toBe(200);
    const { runId } = agentRunStartResponseSchema.parse(start.json());
    await vi.waitFor(async () => expect((await held.rig.get(`${runs}/${runId}?mask=false`)).json()).not.toMatchObject({ state: 'running' }), { timeout: 5_000, interval: 10 });
    const save = (over: Record<string, unknown>) => held.rig.post(`/v1/investigations/${held.rig.investigationId}/checked-lists`, { runId, ...over });
    const saved = `/v1/investigations/${held.rig.investigationId}/checked-list`;
    expect((await save({})).statusCode).toBeGreaterThanOrEqual(400);
    expect((await save({ mask: false })).statusCode).toBe(201);
    expect((await held.rig.get(saved)).statusCode).toBe(404);
    held.events.length = 0;
    expect((await held.rig.get(`${saved}?mask=false`)).statusCode).toBe(200);
    expect(held.reveals()).toEqual(['success']);
    held.person.now = WITHOUT;
    expect((await held.rig.get(`${saved}?mask=false`)).statusCode).toBe(404);
    await held.rig.stop();
  });

  it('writes one denied event for each stored read refused to a person who lost the right to values, whether or not the request asks for them', async () => {
    const held = await started(HOLDER, true);
    const runs = `/v1/agent/investigations/${held.rig.investigationId}/runs`;
    const start = await held.rig.post(runs, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })], mask: false }, { 'idempotency-key': `agent-reveal-${randomUUID()}` });
    const { runId } = agentRunStartResponseSchema.parse(start.json());
    await vi.waitFor(async () => expect((await held.rig.get(`${runs}/${runId}?mask=false`)).json()).not.toMatchObject({ state: 'running' }), { timeout: 5_000, interval: 10 });
    expect((await held.rig.post(`/v1/investigations/${held.rig.investigationId}/checked-lists`, { runId, mask: false })).statusCode).toBe(201);
    const reads = [`${runs}/${runId}/result`, `${runs}/${runId}/checked-list`, `/v1/investigations/${held.rig.investigationId}/checked-list`];
    const refusedReads = () => held.events.filter((event) => event.result !== 'success' && (event.action === 'agent.run.result.read' || event.action === 'checked-list.read')).map((event) => `${event.action} ${event.result}`);
    // a person who still holds the right and asks for no values is refused for the request, not for their access
    for (const url of reads) expect((await held.rig.get(url)).statusCode, url).toBeGreaterThanOrEqual(400);
    expect(refusedReads()).toEqual([]);
    held.person.now = WITHOUT;
    for (const query of ['', '?mask=false']) {
      held.events.length = 0;
      for (const url of reads) expect((await held.rig.get(`${url}${query}`)).statusCode, url).toBeGreaterThanOrEqual(400);
      expect(refusedReads(), query).toEqual(['agent.run.result.read denied', 'checked-list.read denied', 'checked-list.read denied']);
    }
    await held.rig.stop();
  });
});

const NOT_HELD = '0192f000-0000-7000-8000-0000000000ff';

/** Each request that names both a source and an investigation, sent with `mask: false`. */
const NAMING_BOTH: ReadonlyArray<readonly [string, (held: Rig, sourceId: string, investigationId: string) => ReturnType<Rig['rig']['post']>]> = [
  ['an assistant turn', (held, sourceId, investigationId) => turn(held, { sourceId, investigationId, mask: false })],
  ['a case summary', (held, sourceId, investigationId) => held.rig.post('/v1/summary', { sourceId, investigationId, entities: [el('widget', 'W-1'), el('widget', 'W-2')], mask: false }, { 'idempotency-key': `summary-reveal-${randomUUID()}` })],
  ['the start of a run', (held, sourceId, investigationId) => held.rig.post(`/v1/agent/investigations/${investigationId}/runs`, { sourceId, selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })], mask: false }, { 'idempotency-key': `agent-reveal-${randomUUID()}` })],
];

describe.each(NAMING_BOTH)('%s with values that names a source and an investigation that do not go together', (_name, send) => {
  it.each([
    ['another source than the investigation’s', 'second', undefined, false],
    ['another source than the investigation’s, with no event writable', 'second', undefined, true],
    ['an investigation the person does not have', 'demo', NOT_HELD, false],
    ['an investigation the person does not have, with no event writable', 'demo', NOT_HELD, true],
  ])('puts no reveal on record and gives no value, for %s', async (_case, sourceId, investigationId, failing) => {
    const held = await started(HOLDER, true);
    if (failing) held.hooks.fails = SENSITIVE_ACCESS_ACTION;
    const answer = await send(held, sourceId, investigationId ?? held.rig.investigationId);
    expect(answer.statusCode, answer.body).toBeGreaterThanOrEqual(400);
    expect(answer.statusCode, answer.body).toBeLessThan(500);
    expect(held.reveals()).toEqual([]);
    expect(answer.body).not.toContain(VALUE);
    expect(held.sentToModel()).toBe(false);
    await held.rig.stop();
  });
});

describe('two sources of one running application, to a person whose grant is on the first', () => {
  it('works from the values for a question to that source, and masked for the same question to the other', async () => {
    const grants = [{ sourceId: 'demo', viewSensitive: true }, { sourceId: 'second', viewSensitive: false }];
    const held = await started({ ...HOLDER, grants }, false, true);
    const first = await ask(held, { mask: false });
    expect(first.statusCode, first.body).toBe(200);
    expect(held.sentToModel() || first.body.includes(VALUE)).toBe(true);
    held.rig.stub.bodies.length = 0;
    const other = await ask(held, { sourceId: 'second', mask: false });
    expect(other.statusCode, other.body).toBe(200);
    expect(other.body).not.toContain(VALUE);
    expect(held.sentToModel()).toBe(false);
    expect(held.events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION).map((event) => `${event.result} ${String(event.sourceId)}`)).toEqual(['success demo', 'denied second']);
    await held.rig.stop();
  });
});

describe('a query of the Ask folder that uses a masked property', () => {
  const NAMED = { byName: { parameters: ['id'], query: 'MATCH (w:Widget) WHERE w.widgetId = $id AND w.ownerName IS NOT NULL RETURN w LIMIT 5' } };
  const ROW_VALUE = 'Ana Silva';

  async function asked(first: Principal) {
    let reads = 0;
    const held = await started(first, false, false, {
      moreIntents: NAMED,
      answer: (call) => {
        if (call.templateId !== FILE_QUERY_ID) return undefined;
        reads += 1;
        return Promise.resolve({ status: 'rows', rows: [{ w: widgetRow('W-1', ROW_VALUE) }] });
      },
    });
    held.events.length = 0;
    held.rig.stub.script('{"intent":"byName","entities":{"id":"W-1"}}', ANSWER);
    const send = (over: Record<string, unknown>) => held.rig.post('/v1/ask', { sourceId: 'demo', question: 'Which widget is W-1?', ...over });
    return { held, send, reads: () => reads };
  }

  it('runs as written for a person who turned masking off, after the event of the reveal', async () => {
    const { held, send, reads } = await asked(HOLDER);
    const answer = await send({ mask: false });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(reads()).toBe(1);
    expect(held.rig.stub.bodies.join() + answer.body).toContain(ROW_VALUE);
    expect(held.reveals()).toEqual(['success']);
    // only a run of a template or of a pattern stops and asks, so a query of the folder has no token that would continue it
    expect(answer.json()).toMatchObject({ answered: { intent: 'byName' } });
    expect(answer.json()).not.toHaveProperty('answered.continueToken');
    await held.rig.stop();
  });

  it.each([
    ['a holder of the grant who did not ask', HOLDER, {}],
    ['a person without the grant who asks', WITHOUT, { mask: false }],
  ])('is refused before the source is read for %s', async (_, person, over) => {
    const { held, send, reads } = await asked(person);
    const answer = await send(over);
    expect(answer.body).toContain('file-query-masked');
    expect(reads()).toBe(0);
    expect(held.rig.stub.bodies.join() + answer.body).not.toContain(ROW_VALUE);
    expect(held.reveals()).not.toContain('success');
    await held.rig.stop();
  });
});

describe('a continued answer of Ask under a reveal', () => {
  /** The name the rows of the continued template hold. */
  const ROW_VALUE = 'Ana Silva';
  const HEAVY = '{"intent":"sharedGadget","entities":{"id":"W-1"}}';
  const NAMED = { byName: { parameters: ['id'], query: 'MATCH (w:Widget) WHERE w.widgetId = $id AND w.ownerName IS NOT NULL RETURN w LIMIT 5' } };

  /** A question of a holder of the grant that stopped as heavy, asked as `asking` says; `reads` is what the source was asked since. */
  async function stopped(asking: Record<string, unknown> = { mask: false }) {
    const reads: string[] = [];
    const held = await started(HOLDER, false, false, { moreIntents: NAMED, answer: (call) => { reads.push(call.templateId); return undefined; } });
    held.rig.stub.script(HEAVY);
    const answer = askAnswerSchema.parse((await held.rig.post('/v1/ask', { sourceId: 'demo', question: 'Which widgets share a gadget with W-1?', ...asking })).json());
    const continueToken = 'answered' in answer ? answer.answered.continueToken : undefined;
    if (continueToken === undefined) throw new Error('the question was not stopped');
    reads.length = 0;
    held.events.length = 0;
    held.rig.stub.bodies.length = 0;
    held.rig.stub.script('{"sentences":[{"text":"Widgets are listed.","cites":["r1"]}]}');
    const proceed = (over: Record<string, unknown>) => held.rig.post('/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGadget', entities: { id: 'W-1' }, continueToken, ...over });
    /** The continue is turned away, and nothing was read, sent to the model or answered of a value. */
    const refused = async (over: Record<string, unknown>) => {
      const response = await proceed(over);
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST', details: { reason: 'continue-invalid' } } });
      expect(response.body).not.toContain(ROW_VALUE);
      expect(reads).toEqual([]);
      expect(held.rig.stub.bodies).toEqual([]);
    };
    return { held, proceed, refused, reads };
  }

  it('reads with values for a request that asks for them, after its own event', async () => {
    const { held, proceed, reads } = await stopped();
    const answer = await proceed({ mask: false });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(reads).toContain('shared-attribute');
    expect(held.rig.stub.bodies.join() + answer.body).toContain(ROW_VALUE);
    expect(held.reveals()).toEqual(['success']);
    await held.rig.stop();
  });

  it('reads nothing when the event of the reveal cannot be stored', async () => {
    const { held, proceed, reads } = await stopped();
    held.hooks.fails = SENSITIVE_ACCESS_ACTION;
    const answer = await proceed({ mask: false });
    expect(answer.statusCode, answer.body).toBe(503);
    expect(answer.body).not.toContain(ROW_VALUE);
    expect(reads).toEqual([]);
    expect(held.rig.stub.bodies).toEqual([]);
    await held.rig.stop();
  });

  it.each([
    ['one that does not ask', {}],
    ['one that asks for masking', { mask: true }],
  ])('refuses the token of a question asked with masking off to %s', async (_, over) => {
    const { held, refused } = await stopped({ mask: false });
    await refused(over);
    expect(held.reveals()).toEqual([]);
    await held.rig.stop();
  });

  it('refuses the token of a masked question to a request that turns masking off', async () => {
    const { held, refused } = await stopped({});
    await refused({ mask: false });
    await held.rig.stop();
  });

  it('refuses the token once the grant was taken in between', async () => {
    const { held, refused } = await stopped({ mask: false });
    held.person.now = { ...WITHOUT, grantsVersion: 2 };
    await refused({ mask: false });
    expect(held.reveals()).not.toContain('success');
    await held.rig.stop();
  });

  it('does not continue into a query of the folder', async () => {
    const { held, refused } = await stopped({ mask: false });
    await refused({ intent: 'byName', mask: false });
    await refused({ intent: 'byName' });
    await held.rig.stop();
  });
});
