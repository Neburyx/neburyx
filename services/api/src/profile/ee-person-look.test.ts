import { rmSync } from 'node:fs';
import { aiNotesResponseSchema, entityViewKey, investigationResponseSchema, summaryResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import type { AuditEvent, AuditSink, Principal } from '../seams/seams.js';
import { DONE, ROUTE_TO_W1, SUMMARY } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { el, exportWebRoot } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const STARTED: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const CHANGES: readonly (readonly [string, Principal | undefined])[] = [
  ['a grant on another source given', { ...STARTED, grantsVersion: 2, grants: [...(STARTED.grants ?? []), { sourceId: 'other', viewSensitive: false }] }],
  ['the role changed', { ...STARTED, role: 'administrator' }],
  ['the person disabled', undefined],
];
const WITHDRAWN: Principal = { ...STARTED, grantsVersion: 2, grants: [] };
const NOT_A_ROUTE = 'I would rather talk about something else.';
/** A supported sentence that holds no value, so it stands for a person who is masked. */
const ANSWER_TEXT = 'Widget W-1 is listed.';
const ANSWER = JSON.stringify({ sentences: [{ text: ANSWER_TEXT, cites: ['r1'] }] });

/** The application with the AI features, one investigation of `demo` in it, and one person the test can change while a request runs. */
async function started() {
  const person: { now: Principal | undefined } = { now: STARTED };
  const events: AuditEvent[] = [];
  const hooks: { onStored: (event: AuditEvent) => void } = { onStored: () => undefined };
  const sink: AuditSink = {
    record: (event) => {
      events.push(event);
      hooks.onStored(event);
      return Promise.resolve();
    },
  };
  const rig = await startDeliveryRig({ sink }, { policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(STARTED), current: () => Promise.resolve(person.now) }, auditMember: sink, queued: sink });
  events.length = 0;
  /** Changes the person once the record of a model call of this action is stored, so between that call and the next one. */
  const changeAfter = (action: string, to: Principal | undefined): void => {
    hooks.onStored = (event) => {
      if (event.action === action) person.now = to;
    };
  };
  const of = (action: string): readonly AuditEvent[] => events.filter((event) => event.action === action);
  return { rig, person, events, changeAfter, of, sent: () => rig.stub.bodies.length };
}
type Held = Awaited<ReturnType<typeof started>>;

const summary = (held: Held) => {
  held.rig.stub.script(SUMMARY);
  return held.rig.summary();
};
const turn = (held: Held, stream = false) => {
  held.rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
  return held.rig.turn('Which accounts are shown?', {}, stream);
};
const question = (held: Held) => {
  held.rig.stub.script('{"intent":"widgetById","entities":{"id":"W-1"}}', ANSWER);
  return held.rig.post('/v1/ask', { sourceId: 'demo', question: 'Which widget is W-1?' });
};

const ASKS = [
  ['a case summary', summary],
  ['an assistant turn', turn],
  ['a question to Ask', question],
] as const;

describe.each(ASKS)('%s of a person whose access changed before the model was called', (_name, send) => {
  it.each(CHANGES)('sends the model nothing and answers no result with %s', async (_change, now) => {
    const held = await started();
    held.person.now = now;
    const answer = await send(held);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(held.sent()).toBe(0);
    await held.rig.stop();
  });

  it('answers a source lost since as one that is not there, with one denied event, and sends the model nothing', async () => {
    const held = await started();
    held.person.now = WITHDRAWN;
    const answer = await send(held);
    expect(answer.statusCode, answer.body).toBe(404);
    expect(held.sent()).toBe(0);
    // the reveal a summary asks for is refused to a masked person on its own event
    expect(held.events.filter((event) => event.result === 'denied' && event.action !== 'sensitive.access')).toHaveLength(1);
    await held.rig.stop();
  });

  it('is answered while nothing changed, so the refusals above can fail', async () => {
    const held = await started();
    const answer = await send(held);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(held.sent()).toBeGreaterThan(0);
    await held.rig.stop();
  });
});

describe('a later model call of one request', () => {
  const change = CHANGES[1]?.[1];

  it('is not made for the second draft of a case summary', async () => {
    const held = await started();
    held.changeAfter('ai.case-summary', change);
    held.rig.stub.script('not a summary', SUMMARY);
    const answer = await held.rig.summary();
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(1);
    expect(held.of('ai.case-summary').length).toBe(1);
    expect(held.of('ai.case-summary.closed').map((event) => event.result)).toEqual(['failed']);
    expect(answer.body).not.toContain('summaryToken');
    await held.rig.stop();
  });

  it('is not made for the second try of the router', async () => {
    const held = await started();
    held.changeAfter('assistant.route', change);
    held.rig.stub.script(NOT_A_ROUTE, ROUTE_TO_W1, DONE, ANSWER);
    const answer = await held.rig.turn('Which accounts are shown?');
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(1);
    await held.rig.stop();
  });

  it.each([
    ['the step after the route', 'assistant.route', 1],
    ['the answer after that step', 'assistant.agent', 2],
  ])('is not made for %s of an assistant turn', async (_step, action, calls) => {
    const held = await started();
    held.changeAfter(action, change);
    const answer = await turn(held);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.body).not.toContain(ANSWER_TEXT);
    expect(held.sent()).toBe(calls);
    expect(held.of('assistant.turn.closed').map((event) => event.result)).not.toEqual(['success']);
    await held.rig.stop();
  });

  it.each([
    ['the answer from the view', '{"route":"view"}'],
    ['the overview beside a refused verdict', '{"route":"refuse","cause":"verdict"}'],
  ])('is not made for %s, which is drafted while nothing changed', async (_path, route) => {
    const inView = { viewElementKeys: [entityViewKey(el('widget', 'W-1')), JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-1'])] };
    const unchanged = await started();
    unchanged.rig.stub.script(route, SUMMARY);
    const given = await unchanged.rig.turn('What is shown?', inView);
    expect(given.statusCode, given.body).toBe(200);
    expect(unchanged.sent()).toBeGreaterThan(1);
    await unchanged.rig.stop();

    const held = await started();
    held.changeAfter('assistant.route', change);
    held.rig.stub.script(route, SUMMARY);
    const answer = await held.rig.turn('What is shown?', inView);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(held.sent()).toBe(1);
    await held.rig.stop();
  });
});

describe('what the AI features keep of an investigation, for a person whose access changed while the request ran', () => {
  const change = CHANGES[1]?.[1];

  it('copies nothing of a draft into the AI notes, answering as a copy answers a lost right', async () => {
    const held = await started();
    const drafted = summaryResponseSchema.parse((await summary(held)).json());
    if (drafted.status !== 'ok') throw new Error('the summary was not drafted');
    const notes = async () => aiNotesResponseSchema.parse((await held.rig.get(held.rig.notesUrl)).json()).entries;
    const version = async () => investigationResponseSchema.parse((await held.rig.get(`/v1/investigations/${held.rig.investigationId}`)).json()).draft.version;
    const before = await version();
    held.person.now = change;
    const refused = await held.rig.copy(drafted.summaryToken, before);
    held.person.now = STARTED;
    expect(refused.statusCode, refused.body).toBe(403);
    expect([await version(), await notes()]).toEqual([before, []]);
    const given = await held.rig.copy(drafted.summaryToken, before);
    expect(given.statusCode, given.body).toBe(200);
    expect(await notes()).toHaveLength(1);
    await held.rig.stop();
  });

  it('clears no thread', async () => {
    const held = await started();
    await turn(held);
    await held.rig.threadWritten(1);
    const kept = held.rig.threadsKept();
    const clear = () => held.rig.post(`/v1/assistant/investigations/${held.rig.investigationId}/thread/clear`, {});
    held.person.now = change;
    const refused = await clear();
    held.person.now = STARTED;
    expect(refused.statusCode, refused.body).toBe(409);
    expect(held.rig.threadsKept()).toBe(kept);
    expect((await clear()).statusCode).toBe(200);
    expect(held.rig.threadsKept()).not.toBe(kept);
    await held.rig.stop();
  });
});

describe('a streamed assistant turn', () => {
  it('delivers no answer to a person who changed after the last model call, which only the look at each delivery can catch', async () => {
    const held = await started();
    // the closing event is the last thing stored before the answer is written to the stream
    held.changeAfter('assistant.turn.closed', undefined);
    const answer = await turn(held, true);
    const lines = answer.body.trim().split('\n').map((line) => JSON.parse(line) as { readonly event: string; readonly code?: string });
    expect(lines.at(-1)).toMatchObject({ event: 'error', code: 'CONFLICT' });
    expect(lines.filter((line) => line.event === 'answer')).toEqual([]);
    expect(lines.length).toBeGreaterThan(1);
    expect(answer.body).not.toContain(ANSWER_TEXT);
    expect(held.of('request.withheld')).toHaveLength(1);
    await held.rig.stop();
  });

  it('is given whole while nothing changed, so the refusal above can fail', async () => {
    const held = await started();
    const answer = await turn(held, true);
    expect(answer.body).toContain(ANSWER_TEXT);
    await held.rig.stop();
  });
});
