import { askRunResultSchema, assistantStepMembersSchema, assistantTurnAnswerSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import type { FixtureReply } from '../../../ai-runtime/src/testing/fixture.js';
import { hiddenBeside, removeAskFolders } from '../testing/ask-folder.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { VIEW_BODY, answerOf, heavyResult, nodeOf, offerOf, ok, okResult, rig, routeAsk, type Rig, type RigOptions } from '../testing/assistant-rig.js';

afterAll(removeAskFolders);

const SHARED = routeAsk('shared', { id: 'A-1' });
const TOOL = ok(JSON.stringify({ tool: 'byId', values: { id: 'A-2' } }));
const DONE = ok('{"done":true}');
const sentences = (...list: { text: string; cites: string[] }[]) => ok(JSON.stringify({ sentences: list }));
const sequence = (...replies: FixtureReply[]) => {
  let next = 0;
  return () => replies[Math.min(next++, replies.length - 1)] ?? DONE;
};
const LABELLED = {
  byId: { label: 'Account by id', parameters: ['id'], query: 'MATCH (n) WHERE n.id = $id RETURN n LIMIT 5' },
  shared: { label: 'Accounts at the same bank', parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } },
};

/** One turn through the route with `emit`, and the events it sent, in order. */
async function streamed(options: RigOptions, body: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  const t = await rig(options);
  const events: { name: string; members: Record<string, unknown> }[] = [];
  const answer = await answerOf(t.route.handler(t.request({ ...VIEW_BODY, ...body }, { emit: (name: string, members: unknown) => events.push({ name, members: members as Record<string, unknown> }), ...over })));
  return { t, events, answer };
}
const phases = (events: { members: Record<string, unknown> }[]): unknown[] => events.map((event) => event.members['phase']);
const loopOptions = (over: Partial<RigOptions> = {}): RigOptions => ({ reply: SHARED, step: sequence(TOOL, DONE), answer: sentences({ text: 'Account A-1 is listed.', cites: ['r1'] }), run: () => ({ status: 'ok', result: okResult() }), ...over });

describe('the steps a streamed turn reports', () => {
  it('says routing, reading the view and answering, in that order, before each starts, for a message on the view', async () => {
    const { events, answer } = await streamed({ view: sentences({ text: 'Account A-1 is in view.', cites: ['n1'] }) });
    expect(events.map((event) => event.name)).toEqual(['step', 'step', 'step']);
    expect(phases(events)).toEqual(['routing', 'reading-view', 'answering']);
    expect(events.map((event) => event.members['n'])).toEqual([1, 2, 3]);
    expect(answer).toMatchObject({ status: 'answered', route: 'view' });
  });

  it('ends with the same answer the JSON route gives for the same turn, and every event fits the contract', async () => {
    const options: RigOptions = { view: sentences({ text: 'Account A-1 is in view.', cites: ['n1'] }) };
    const withEvents = await streamed(options);
    const plain = await rig(options);
    const plainAnswer = await answerOf(plain.route.handler(plain.request(VIEW_BODY)));
    expect(assistantTurnAnswerSchema.safeParse(withEvents.answer).success).toBe(true);
    expect(withEvents.answer).toEqual(plainAnswer);
    for (const event of withEvents.events) expect(assistantStepMembersSchema.safeParse(event.members).success).toBe(true);
  });

  it('sends nothing for a request that is not streamed', async () => {
    const t = await rig({ view: sentences({ text: 'Account A-1 is in view.', cites: ['n1'] }) });
    expect(t.request(VIEW_BODY).emit).toBeUndefined();
    expect(await answerOf(t.route.handler(t.request(VIEW_BODY)))).toMatchObject({ status: 'answered' });
  });

  it('gives each read of the loop its tool, its label when the intent has one, and its subject, then answering', async () => {
    const { events } = await streamed(loopOptions({ intents: LABELLED }), { message: 'Show A-1 and A-2' });
    const reads = events.filter((event) => event.members['phase'] === 'reading').map((event) => event.members);
    expect(reads).toEqual([
      { n: 2, phase: 'reading', tool: 'shared', label: 'Accounts at the same bank', subject: 'A-1', kind: 'intent' },
      { n: 4, phase: 'reading', tool: 'byId', label: 'Account by id', subject: 'A-2', kind: 'intent' },
    ]);
    expect(phases(events)).toEqual(['routing', 'reading', 'read-done', 'reading', 'read-done', 'answering']);
  });

  it('tells no subject for a read whose value names, where the read takes a type, one the person does not see', async () => {
    const typed = { byId: LABELLED.byId, shared: { parameters: ['id', 'kind'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: '$kind', via: 'USES_SHAPE' } } };
    const step = ok(JSON.stringify({ tool: 'shared', values: { id: 'A-2', kind: 'vault' } }));
    const hiddenTypes = () => hiddenBeside({ entityTypes: ['vault'], relationshipTypes: [], names: ['vault'] });
    const options = loopOptions({ intents: typed, reply: routeAsk('shared', { id: 'A-1', kind: 'vault' }), step: sequence(step, DONE) });
    const subjects = async (given: RigOptions, over: Record<string, unknown> = {}) => {
      const read = (await streamed(given, { message: 'Show A-1 and A-2 in the vault' }, over)).events.filter((event) => event.members['phase'] === 'reading');
      expect(read.length).toBeGreaterThan(0);
      return read.map((event) => event.members['subject'] ?? '').join('');
    };
    expect(await subjects(options)).toContain('vault');
    expect(await subjects(options, { hiddenTypes })).toBe('');
  });

  it('tells no such subject for the one read of a turn with no tool loop', async () => {
    const typed = { shared: { parameters: ['id', 'kind'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: '$kind', via: 'USES_SHAPE' } } };
    const hiddenTypes = () => hiddenBeside({ entityTypes: ['vault'], relationshipTypes: [], names: ['vault'] });
    const options: RigOptions = { intents: typed, reply: routeAsk('shared', { id: 'A-1', kind: 'vault' }), run: () => ({ status: 'ok', result: okResult() }) };
    const subjects = async (over: Record<string, unknown> = {}) => (await streamed(options, { message: 'Show A-1 in the vault' }, over)).events.filter((event) => event.members['phase'] === 'reading').map((event) => event.members['subject'] ?? '').join('');
    expect(await subjects()).toContain('vault');
    expect(await subjects({ hiddenTypes })).toBe('');
  });

  it('shows the id as the tool and no label for an intent without one', async () => {
    const { events } = await streamed(loopOptions(), { message: 'Show A-1 and A-2' });
    const first = events.find((event) => event.members['phase'] === 'reading');
    expect(first?.members).toMatchObject({ tool: 'shared' });
    expect(first?.members).not.toHaveProperty('label');
  });

  it('shows a label with markup as text and keeps a long subject within the limit of the event', async () => {
    const longId = 'A'.repeat(150);
    const { events } = await streamed(loopOptions({ reply: routeAsk('shared', { id: longId }), intents: { ...LABELLED, shared: { ...LABELLED.shared, label: '<b>Accounts</b>' } } }), { message: 'Show it' });
    const first = events.find((event) => event.members['phase'] === 'reading')?.members;
    expect(first?.['label']).toBe('<b>Accounts</b>');
    expect(String(first?.['subject']).length).toBeLessThanOrEqual(400);
    for (const event of events) expect(assistantStepMembersSchema.safeParse(event.members).success).toBe(true);
  });

  it('shows what the analyst typed as the subject of a masked turn: the accepted values and no value read from a result', async () => {
    const { events } = await streamed(loopOptions({ reply: routeAsk('shared', { id: 'Ana Silva' }) }), { message: 'Show Ana Silva', mask: true });
    const first = events.find((event) => event.members['phase'] === 'reading')?.members;
    expect(first?.['subject']).toBe('Ana Silva');
    expect(JSON.stringify(events)).not.toContain('Account A-1');
  });

  it('puts nothing a model wrote in any event: a canary in the router reply, in the text the agent writes around its calls and in the answer, none in an event', async () => {
    const CANARY = 'zzcanaryzz';
    const bareView = JSON.stringify({ route: 'view' });
    // the router: a reply with the canary around the route is asked for again; the answer carries the canary, since the person is shown it
    let routed = 0;
    const viewed = await streamed({ routerMaxCalls: 3, maxCalls: 6, reply: () => ok(routed++ === 0 ? `${CANARY} ${bareView}` : bareView), step: sequence(ok(JSON.stringify({ tool: 'view', values: {} })), DONE), answer: sentences({ text: `Account A-1 is in view ${CANARY}.`, cites: ['n1'] }) });
    expect(JSON.stringify(viewed.answer)).toContain(CANARY);
    expect(viewed.events.length).toBeGreaterThan(0);
    expect(JSON.stringify(viewed.events)).not.toContain(CANARY);
    // the agent: text it writes around a call is never shown, and so never told
    const step = sequence(ok(`${CANARY} not a tool request`));
    const looped = await streamed(loopOptions({ step, answer: sentences({ text: 'Account A-1 is listed.', cites: ['r1'] }) }), { message: 'Show A-1 and A-2' });
    expect(JSON.stringify(looped.answer)).not.toContain(CANARY);
    expect(JSON.stringify(looped.events)).not.toContain(CANARY);
  });

  it('tells the view read and the next read of a view turn in order: routing, the view, its read, the read, its read, answering', async () => {
    const asksRead = ok(JSON.stringify({ tool: 'byId', values: { id: 'A-2' } }));
    const { events } = await streamed(loopOptions({ reply: ok(JSON.stringify({ route: 'view' })), step: sequence(ok(JSON.stringify({ tool: 'view', values: {} })), asksRead, DONE), intents: LABELLED }), { message: 'What is in view, and read A-2' });
    expect(phases(events)).toEqual(['routing', 'reading-view', 'read-done', 'reading', 'read-done', 'answering']);
  });

  it('tells the first read of an Ask turn once when the loop is on and the model has nothing more to read, and what it tells is what the answer lists', async () => {
    const { events, answer } = await streamed(loopOptions({ step: sequence(DONE) }), { message: 'Show A-1' });
    expect(phases(events)).toEqual(['routing', 'reading', 'read-done', 'answering']);
    if (answer.status !== 'answered' || answer.route !== 'ask' || answer.reads === undefined) throw new Error('not an answer of the ask route with reads');
    expect(events.find((event) => event.members['phase'] === 'read-done')?.members['read']).toEqual(answer.reads[0]);
  });

  it('tells the read of a saved pattern under the pattern name the answer lists, whether the loop goes on from it or not', async () => {
    const pattern = offerOf('22222222-2222-4222-8222-222222222222', 'Mine');
    for (const step of [sequence(TOOL, DONE), sequence(DONE)]) {
      const { events, answer } = await streamed(loopOptions({ patterns: [pattern], reply: routeAsk('saved-pattern', { pattern: 'pat_1' }), step }), { message: 'Run mine' });
      if (answer.status !== 'answered' || answer.route !== 'ask' || answer.reads === undefined) throw new Error('not an answer of the ask route with reads');
      const told = events.filter((event) => event.members['phase'] === 'read-done');
      expect(told[0]?.members['read']).toEqual(answer.reads[0]);
      expect(answer.reads[0]).toMatchObject({ kind: 'pattern', tool: 'Mine' });
    }
  });

  it('tells the application’s own reads, such as the typology, as a read with its kind, and tells the finished read with the record the answer lists', async () => {
    const { events, answer } = await streamed(loopOptions({ typology: ['Fan-in: many sources send money to one receiver.'], step: sequence(ok(JSON.stringify({ tool: 'typology', values: {} })), DONE) }), { message: 'Show the typology' });
    const reading = events.map((event) => event.members).find((members) => members['phase'] === 'reading' && members['kind'] === 'typology');
    expect(reading).toBeDefined();
    const told = events.map((event) => event.members).filter((members) => members['phase'] === 'read-done' && (members['read'] as { kind?: string }).kind === 'typology');
    expect(told).toHaveLength(1);
    if (answer.status !== 'answered' || !('reads' in answer) || answer.reads === undefined) throw new Error('no reads');
    expect(answer.reads.filter((entry) => entry.kind === 'typology')).toEqual([told[0]?.['read']]);
    for (const event of events) expect(assistantStepMembersSchema.safeParse(event.members).success).toBe(true);
  });

  it('sends at most twice maxSteps + 4 events in a turn that reads as often as it may', async () => {
    const many = sequence(...Array.from({ length: 12 }, (_unused, index) => ok(JSON.stringify({ tool: 'byId', values: { id: `A-${index + 2}` } }))));
    const { events } = await streamed(loopOptions({ step: many, loopSteps: 4 }), { message: 'Show A-1 and everything' });
    expect(events.length).toBeLessThanOrEqual(2 * 4 + 4);
    expect(phases(events).at(-1)).toBe('read-done');
  });

  it('ends a turn whose model call failed with the unavailable answer after its steps, and writes the closing event once', async () => {
    const { t, events, answer } = await streamed({ view: { kind: 'failed', code: 'timeout' } });
    expect(phases(events)).toEqual(['routing', 'reading-view', 'answering']);
    expect(answer).toMatchObject({ status: 'unavailable' });
    expect(t.events.filter((event) => event.action === 'assistant.turn.closed')).toHaveLength(1);
  });

  describe('with a type hidden from the person', () => {
    const hidden = { hiddenTypes: () => hiddenBeside({ entityTypes: ['gizmo'], relationshipTypes: [], names: ['gizmo'] }) };
    /** As the gate: a record of a type the person's view does not hold, hidden or unknown, is one that is not found. */
    const gate = (_continuing: boolean, asked: unknown) => {
      return /gizmo|nothing/.test(JSON.stringify(asked)) ? { status: 'refused' as const, refusal: { code: 'NOT_FOUND' as const } } : { status: 'ok' as const, result: okResult() };
    };
    const entity = (entityType: string) => ok(JSON.stringify({ tool: 'entity', values: { entityType, stableId: 'Z-9' } }));

    it('tells no value of a read the model asked for that names one, streamed or not, and tells a hidden and an unknown type alike', async () => {
      const told: unknown[] = [];
      for (const entityType of ['gizmo', 'nothing']) {
        const options = loopOptions({ step: sequence(entity(entityType), DONE), run: gate });
        const { events, answer } = await streamed(options, {}, hidden);
        expect(events.filter((event) => event.members['tool'] === 'entity')).toHaveLength(1);
        expect(answer).toMatchObject({ reads: expect.arrayContaining([{ tool: 'entity', kind: 'intent', read: false }]) });
        expect(JSON.stringify([events, answer])).not.toMatch(new RegExp(`${entityType}|Z-9`));
        const plain = await rig(options);
        expect(JSON.stringify(await answerOf(plain.route.handler(plain.request(VIEW_BODY, hidden))))).not.toMatch(new RegExp(`${entityType}|Z-9`));
        told.push(events.map((event) => event.members));
      }
      expect(told[0]).toEqual(told[1]);
      const { events } = await streamed(loopOptions({ step: sequence(entity('widget'), DONE), run: gate, types: ['widget'] }), { message: 'What is Z-9?' }, hidden);
      expect(events.find((event) => event.members['tool'] === 'entity')?.members).toMatchObject({ subject: 'widget, Z-9' });
    });

    it('tells no read of an intent the router names that the source does not offer the person', async () => {
      const { events, answer } = await streamed({ reply: routeAsk('gizmoLinks', { id: 'A-1' }), run: gate }, {}, hidden);
      expect(JSON.stringify([events, answer])).not.toContain('gizmoLinks');
      expect(phases(events)).toEqual(['routing']);
    });
  });

  it('ends a refused turn with its answer and no read step', async () => {
    const { events, answer } = await streamed({ reply: ok(JSON.stringify({ route: 'refuse', cause: 'verdict' })) }, { message: 'Is it fraud?' });
    expect(phases(events)).toEqual(['routing']);
    expect(answer).toMatchObject({ status: 'answered', route: 'refuse', cause: 'verdict' });
  });

  it('says only routing for a meaning question, which makes no read', async () => {
    const meaning = ok(JSON.stringify({ route: 'meaning', types: ['widget'] }));
    const { events, answer } = await streamed({ reply: meaning }, { message: 'What is a widget?' }, { typeDescriptions: () => ({ entityTypes: [{ type: 'widget', label: 'Widget', displayName: 'Widget', description: 'A widget is a unit.' }], relationshipTypes: [] }) });
    expect(phases(events)).toEqual(['routing']);
    expect(answer).toMatchObject({ status: 'meaning' });
  });
});

export type { Rig };

describe('what a line tells of a value the model wrote', () => {
  const byId = (id: string) => ok(JSON.stringify({ tool: 'byId', values: { id } }));
  const asking = (id: string, run: RigOptions['run'] = () => ({ status: 'ok', result: okResult() })): RigOptions => loopOptions({ intents: LABELLED, step: sequence(byId(id), DONE), run });
  const subjects = (events: { members: Record<string, unknown> }[], answer: unknown): unknown[] => [
    events.find((event) => event.members['phase'] === 'reading' && event.members['tool'] === 'byId')?.members['subject'],
    (answer as { reads: { tool: string; subject?: string }[] }).reads.find((read) => read.tool === 'byId')?.subject,
  ];

  it.each(['Gadget', 'Account A-1'])('tells no line a value the person does not hold (%s)', async (value) => {
    const { events, answer } = await streamed(asking(value), { message: 'What is here?' });
    expect(subjects(events, answer)).toEqual([undefined, undefined]);
    expect(JSON.stringify(events)).not.toContain(value);
  });

  it('tells the id of an element of the view', async () => {
    const { events, answer } = await streamed(asking('A-2'), { message: 'What is here?' });
    expect(subjects(events, answer)).toEqual(['A-2', 'A-2']);
  });

  it('tells the id of an element an earlier read of the turn gave', async () => {
    const found = askRunResultSchema.parse({ templateId: 'shared-attribute', result: { status: 'ok', templateId: 'shared-attribute', templateVersion: '1', count: { quality: 'exact', value: 1, scope: 'test' }, matchIds: [nodeOf('A-7').ref], nodes: [nodeOf('A-1'), nodeOf('A-7')], edges: [], notices: [], warnings: [] } });
    const { events, answer } = await streamed(asking('A-7', () => ({ status: 'ok', result: found })), { message: 'What is here?' });
    expect(subjects(events, answer)).toEqual(['A-7', 'A-7']);
  });

  it('tells no line a value the person does not hold for a read that found nothing', async () => {
    const { events } = await streamed(asking('Gadget', () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } })), { message: 'What is here?' });
    const done = events.map((event) => event.members['read'] as { tool: string } | undefined).find((read) => read?.tool === 'byId');
    expect(done).toMatchObject({ read: true, rows: 0 });
    expect(JSON.stringify(events)).not.toContain('Gadget');
  });

  it('tells no line of a turn with no tool loop a value the person does not hold', async () => {
    const { events, answer } = await streamed({ intents: LABELLED, reply: routeAsk('byId', { id: 'Gadget' }), run: () => ({ status: 'ok', result: okResult() }) }, { message: 'What is here?' });
    expect(subjects(events, answer)).toEqual([undefined, undefined]);
    expect(JSON.stringify(events)).not.toContain('Gadget');
  });

  const heavyFor = (id: string): RigOptions['run'] => (continuing, asked) => ({ status: 'ok', result: !continuing && JSON.stringify(asked).includes(`"${id}"`) ? heavyResult() : okResult() });

  it('asks nobody to confirm a read whose subject they cannot be shown: the step ends as not read', async () => {
    const pending = createMemoryAssistantPendingStore();
    const { events, answer } = await streamed({ ...asking('Gadget', heavyFor('Gadget')), pending }, { message: 'What is here?' });
    expect(answer).toMatchObject({ status: 'answered', reads: expect.arrayContaining([{ tool: 'byId', kind: 'intent', label: 'Account by id', read: false }]) });
    expect([...pending.rows.values()]).toEqual([]);
    expect(JSON.stringify([events, answer])).not.toContain('Gadget');
  });

  it('asks to confirm a read of an element of the view, with that element as its subject', async () => {
    const { answer } = await streamed({ ...asking('A-2', heavyFor('A-2')), pending: createMemoryAssistantPendingStore() }, { message: 'What is here?' });
    expect(answer).toMatchObject({ status: 'confirmation', step: { tool: 'byId', subject: 'A-2' } });
  });
});
