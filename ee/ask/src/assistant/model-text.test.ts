import { randomUUID } from 'node:crypto';
import type { AssistantThreadTurnWrite } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import type { FixtureReply } from '../../../ai-runtime/src/testing/fixture.js';
import { hiddenBeside, removeAskFolders } from '../testing/ask-folder.js';
import { BODY, V, VIEW_BODY, answerOf, heavyResult, nodeOf, ok, okResult, rig, routeAsk, sign, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { openedPayload } from './plan-token.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';

afterAll(removeAskFolders);

/*
 * A stand-in for the model writes the name of a type hidden from the person into each field it fills, one field at a time. Nothing the person is answered, is told while the turn runs or finds in their
 * thread may hold the name, but what a read ran with, shown as "Understood as" and kept with its card for the person to see what ran, and a sentence of the model's own prose: the model is never given the
 * name, so what it writes of itself tells nothing, and a sentence removed for it would tell that the type exists.
 */
const MARK = 'zzmarked';
const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';

const ref = (stableId: string) => ({ entityType: 'widget', stableId });
const INTENTS = {
  shared: { parameters: ['id'], template: 'shared-attribute', settings: { ref: ref('$id'), attributeType: 'shape', via: 'USES_SHAPE' } },
  paths: { parameters: ['from', 'to'], template: 'shortest-paths', settings: { ends: [ref('$from'), ref('$to')], relTypes: ['OWNS'], maxHops: 2, limit: 5 } },
  ofKind: { parameters: ['id', 'kind'], template: 'shared-attribute', settings: { ref: ref('$id'), attributeType: '$kind', via: 'USES_SHAPE' } },
};

const json = (value: unknown): FixtureReply => ok(JSON.stringify(value));
const SHARED = routeAsk('shared', { id: 'A-1' });
const DONE = json({ done: true });
const SAID = json({ sentences: [{ text: `${V.titleOf('A-1')} is listed.`, cites: ['r1'] }] });
const sequence = (...replies: FixtureReply[]) => {
  let next = 0;
  return () => replies[Math.min(next++, replies.length - 1)] ?? DONE;
};
const clarify = (over: Record<string, unknown>) => json({ route: 'clarify', intent: 'paths', role: 'from', entities: {}, candidates: ['c1', 'c2'], ...over });

/** The gate refuses a read that names an entity type hidden from the person, so the stand-in for it does too. */
const gate: NonNullable<RigOptions['run']> = (_continuing, asked) => (JSON.stringify(asked).includes(`"entityType":"${MARK}"`) ? { status: 'refused', refusal: { code: 'NOT_FOUND' } } : { status: 'ok', result: okResult() });

/** What a text says to whoever reads it: the part of a token before its signature is decoded, as a browser can; what it holds encrypted stays unreadable. */
const readable = (value: unknown): string => JSON.stringify(value).replace(/"\d+\.([A-Za-z0-9_-]{40,})\.[0-9a-f]+"/g, (_token, payload: string) => Buffer.from(payload, 'base64url').toString());

/** One streamed turn over a thread that holds two elements, and everything that reaches the person from it. */
async function turn(options: RigOptions) {
  const threads = createMemoryAssistantThreadStore();
  const seeded: AssistantThreadTurnWrite = { id: randomUUID(), investigationId: INVESTIGATION, userId: PERSON, at: new Date(1_800_000_000_000), questionHash: 'a'.repeat(64), route: 'ask', outcome: 'answered', intent: 'shared', templateId: 'shared-attribute', steps: 1, entities: [], citationRefs: [{ sourceId: 'demo', ...ref('A-1') }, { sourceId: 'demo', ...ref('A-2') }] };
  await threads.append(seeded, await threads.epoch(INVESTIGATION, PERSON));
  const writes: Promise<unknown>[] = [];
  const made = await rig({ intents: INTENTS, run: gate, readNodes: (refs) => refs.entities.map((entity) => nodeOf(entity.stableId)), threadStore: threads, records: { enqueue: (job) => void writes.push(job.write()) }, ...options });
  const events: unknown[] = [];
  const over = { principalId: PERSON, emit: (_name: string, members: unknown) => events.push(members), hiddenTypes: () => hiddenBeside({ entityTypes: [MARK], relationshipTypes: [], names: [MARK] }) };
  const answer = await answerOf(made.route.handler(made.request({ ...VIEW_BODY, investigationId: INVESTIGATION, message: 'Show A-1 and A-2' }, over)));
  // a write may queue the next one, so they are awaited until none is new; one that fails fails the case
  for (let awaited = -1; awaited !== writes.length; ) {
    awaited = writes.length;
    await Promise.all(writes);
  }
  const stored = threads.threads.get(`${INVESTIGATION}:${PERSON}`)?.turns.slice(1) ?? [];
  return { answer, events, stored };
}

const loop = (step: unknown, over: Partial<RigOptions> = {}): RigOptions => ({ reply: SHARED, step: sequence(json(step), DONE), answer: SAID, ...over });

type Ran = readonly [status: string, route: string | undefined, stored: readonly string[], steps?: number | undefined, seen?: string];

/** Every field of a reply that the model fills, beside the values a read runs with. */
const FIELDS: readonly (readonly [string, RigOptions, Ran])[] = [
  ['the names it asks the meaning of', { reply: json({ route: 'meaning', types: [MARK] }) }, ['not-answered', 'view', ['view refused']]],
  ['the names beside a view route', { reply: json({ route: 'view', types: [MARK] }), view: json({ sentences: [{ text: `${V.titleOf('A-1')} is in view.`, cites: ['n1'] }] }) }, ['answered', 'view', ['view answered'], undefined, `${V.titleOf('A-1')} is in view.`]],
  ['the cause of a refusal', { reply: json({ route: 'refuse', cause: MARK }) }, ['answered', 'refuse', ['refuse refused']]],
  ['the name of the question type it routes to', { reply: routeAsk(MARK, { id: 'A-1' }) }, ['answered', 'ask', ['ask refused']]],
  ['the name of an input of the question it routes to', { reply: routeAsk('shared', { id: 'A-1', [MARK]: MARK }) }, ['answered', 'ask', ['ask refused']]],
  ['the role of an element it names by key', { reply: json({ route: 'ask', intent: 'shared', entities: {}, elements: { [MARK]: 'c99' } }) }, ['answered', 'refuse', ['refuse refused']]],
  ['the question type it asks a choice for', { reply: clarify({ intent: MARK }) }, ['answered', 'refuse', ['refuse refused']]],
  ['the role it asks a choice for', { reply: clarify({ role: MARK }) }, ['answered', 'refuse', ['refuse refused']]],
  ['another value of a choice it asks for', { reply: clarify({ entities: { to: MARK } }) }, ['answered', 'refuse', ['refuse refused']]],
  ['the type value of a choice it asks for', { reply: clarify({ intent: 'ofKind', role: 'id', entities: { kind: MARK } }) }, ['answered', 'refuse', ['refuse refused']]],
  ['another value beside a key that is not held', { reply: json({ route: 'ask', intent: 'paths', entities: { to: MARK }, elements: { from: 'c99' } }) }, ['answered', 'refuse', ['refuse refused']]],
  ['an undeclared value beside a key that is not held', { reply: json({ route: 'ask', intent: 'paths', entities: { to: 'A-2', [MARK]: MARK }, elements: { from: 'c99' } }) }, ['clarification', undefined, []]],
  ['the tool of a step', loop({ tool: MARK, values: {} }), ['answered', 'ask', ['ask answered'], 1, `${V.titleOf('A-1')} is listed.`]],
  ['the name of a value of a step', loop({ tool: 'shared', values: { [MARK]: MARK } }), ['answered', 'ask', ['ask answered'], 1, `${V.titleOf('A-1')} is listed.`]],
  ['the name of a value beside those of a step', loop({ tool: 'shared', values: { id: 'A-2', [MARK]: MARK } }), ['answered', 'ask', ['ask answered'], 1, `${V.titleOf('A-1')} is listed.`]],
  ['the type value of a step', loop({ tool: 'entity', values: { entityType: MARK, stableId: MARK } }), ['answered', 'ask', ['ask answered'], 2, `${V.titleOf('A-1')} is listed.`]],
  ['the type value of a question of a step', loop({ tool: 'ofKind', values: { id: 'A-1', kind: MARK } }), ['answered', 'ask', ['ask answered'], 2, `${V.titleOf('A-1')} is listed.`]],
  ['a value of a step that is heavy', loop({ tool: 'shared', values: { id: MARK } }, { pending: createMemoryAssistantPendingStore(), run: (_continuing, asked) => (JSON.stringify(asked).includes(MARK) ? { status: 'ok', result: heavyResult() } : { status: 'ok', result: okResult() }) }), ['answered', 'ask', ['ask answered'], 2, `${V.titleOf('A-1')} is listed.`]],
];

describe('a name of a hidden type that the model writes into a field of its reply', () => {
  it.each(FIELDS)('does not reach the person: %s', async (_field, options, [status, route, rows, steps, seen]) => {
    const { answer, events, stored } = await turn(options);
    expect(answer).toMatchObject({ status, ...(route === undefined ? {} : { route }), ...(steps === undefined ? {} : { steps }) });
    expect(stored.map((row) => `${row.route} ${row.outcome}`)).toEqual(rows);
    if (seen !== undefined) expect(readable(answer)).toContain(seen);
    expect(readable([answer, events, stored])).not.toContain(MARK);
  });
});

describe('a sentence the model writes of its own', () => {
  it.each([MARK, 'zzabsent'])('is answered the same for the name of a hidden type and for one nothing declares: %s', async (word) => {
    const view = await turn({ reply: json({ route: 'view' }), view: json({ sentences: [{ text: `${V.titleOf('A-1')} is a ${word}.`, cites: ['n1'] }] }) });
    expect(readable(view.answer)).toContain(`${V.titleOf('A-1')} is a ${word}.`);
    const stepped = await turn(loop({ done: true }, { answer: json({ sentences: [{ text: `A ${word} is listed.`, cites: ['r1'] }] }) }));
    expect(readable(stepped.answer)).toContain(`A ${word} is listed.`);
  });
});

// the plan of a heavy wait travels to the person, who holds it: neither what it shows nor what it seals may hold the name
describe('the plan of a wait', () => {
  const heavyOnSecond: NonNullable<RigOptions['run']> = (continuing, asked) => (JSON.stringify(asked).includes('"stableId":"A-2"') ? { status: 'ok', result: heavyResult() } : gate(continuing, asked));
  const waited = (earlier: unknown) => turn({ reply: SHARED, step: sequence(json(earlier), json({ tool: 'shared', values: { id: 'A-2' } }), DONE), answer: SAID, pending: createMemoryAssistantPendingStore(), run: heavyOnSecond });

  it.each([
    ['a step that searched for it', { tool: 'search', values: { entityType: 'widget', text: MARK } }],
    ['a step that ran with it', { tool: 'shared', values: { id: MARK } }],
  ])('shows nothing of %s to whoever holds it', async (_name, earlier) => {
    const { answer, events, stored } = await waited(earlier);
    expect(answer).toMatchObject({ status: 'confirmation' });
    const kept = (value: unknown): string => readable(JSON.parse(JSON.stringify(value, (key, held: unknown) => (key === 'entities' || key === 'values' ? undefined : held))));
    expect(kept([answer, events, stored])).not.toContain(MARK);
  });

  it('holds nothing a step the gate refused was given', async () => {
    const { answer } = await waited({ tool: 'entity', values: { entityType: MARK, stableId: MARK } });
    if (answer.status !== 'confirmation') throw new Error(`not waiting: ${answer.status}`);
    const sealed = openedPayload(sign, answer.plan.split('.')[1] ?? '');
    expect(sealed).toContain('"tool":"entity"');
    expect(sealed).not.toContain(MARK);
  });
});

// what the cases above rest on: a step of these questions is offered to the person and is read
describe('a step of the stand-in', () => {
  it('is read, when its values are ones the person holds', async () => {
    const { answer } = await turn(loop({ tool: 'shared', values: { id: 'A-2' } }));
    expect(answer).toMatchObject({ steps: 2, reads: [{ tool: 'shared', read: true }, { tool: 'shared', subject: 'A-2', read: true }] });
  });
});

describe('a value the model wrote that a read ran with', () => {
  const kept = (value: unknown): string => readable(JSON.parse(JSON.stringify(value, (key, held: unknown) => (key === 'entities' || key === 'values' ? undefined : held))));

  it.each([
    ['the question it routes to', { reply: routeAsk('shared', { id: MARK }) }],
    ['a step', loop({ tool: 'shared', values: { id: MARK } })],
  ] satisfies readonly (readonly [string, RigOptions])[])('is shown only as what the read ran with, for %s', async (_name, options) => {
    const { answer, events, stored } = await turn(options);
    expect(readable(events)).not.toContain(MARK);
    expect(JSON.stringify([answer, stored])).toContain(MARK);
    expect(kept([answer, stored])).not.toContain(MARK);
  });
});
