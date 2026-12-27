import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entityViewKey, readViewKeys } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDeliveryRig, type DeliveryRig, type DeliveryRigOptions } from '../testing/ai-delivery-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { differing, recorder, type Drive } from '../testing/observed.js';
import { el } from '../testing/export-rig.js';

const HIDDEN = /gadget|made_from/i;
const node = (entityType: string, stableId: string) => entityViewKey({ sourceId: 'demo', entityType, stableId });
const VIEW = [node('widget', 'W-1')];
/** What a view made before a type was hidden still holds: a record of it, a relationship to it and a derived link through it. */
const STALE = [node('gadget', 'GT-1'), JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'M-1']), JSON.stringify(['edge', 'demo', 'derived', 'gadget-sharers', node('widget', 'W-1'), node('widget', 'W-2')])];
const OF_STALE = /gadget|made_from|GT-1|M-1/i;
const SEEN = { text: 'W-1 is a widget.', cites: ['n1'] };
const SAID = { text: 'W-1 is a gadget.', cites: ['n1'] };

const start = (options: DeliveryRigOptions = {}, sink: Parameters<typeof startDeliveryRig>[0]['sink'] = { record: async () => undefined }) => startDeliveryRig({ sink }, options);
const startHiding: typeof start = (options = {}, sink) =>
  start(
    {
      ...options,
      policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { entityTypes: ['gadget'] } }),
      declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']) }),
    },
    sink,
  );

function turnOnTheView(rig: DeliveryRig, blocks: readonly unknown[], keys: readonly string[] = VIEW) {
  rig.stub.script('{"route":"view"}', '{"tool":"view","values":{}}', '{"done":true}', JSON.stringify({ blocks }));
  return rig.turn('What is in view?', { viewElementKeys: keys });
}

const sentences = (...all: readonly unknown[]) => ({ kind: 'sentences', sentences: all });

const foundIn = (text: string, names: RegExp = HIDDEN): string | undefined => names.exec(text)?.[0];

/** What the threads hold once the turn just made is stored: a check before that would pass on an empty thread. */
async function keptWith(rig: DeliveryRig, before: number): Promise<string> {
  for (let wait = 0; wait < 500 && rig.turnsKept() === before; wait += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  await rig.threadWritten(0);
  expect(rig.turnsKept()).toBe(before + 1);
  return rig.threadsKept();
}

describe('the model requests of a turn of a person nothing is hidden from', () => {
  it('name the type the cases below hide, so that its absence there says something', async () => {
    const rig = await start();
    await turnOnTheView(rig, [sentences(SEEN)]);
    expect(rig.stub.bodies.join('')).toMatch(HIDDEN);
    await rig.stop();
  });

  it('name each element of a view that holds it, so that the case of a stale view says something', async () => {
    const rig = await start();
    await turnOnTheView(rig, [sentences(SEEN)], [...VIEW, ...STALE]);
    const [router = ''] = rig.stub.bodies;
    for (const name of ['GT-1', 'MADE_FROM', 'M-1', 'gadget-sharers']) expect(router).toContain(name);
    await rig.stop();
  });
});

describe('a person a type is hidden from, over instructions that name no type', () => {
  let rig: DeliveryRig;
  beforeAll(async () => {
    rig = await startHiding();
  });
  afterAll(async () => {
    await rig.stop();
  });

  it('gets an intent over it as one the folder does not have, with no read of the source', async () => {
    rig.stub.script('{"intent":"sharedGadget","entities":{"id":"W-1"}}');
    const reads = rig.executor.calls.length;
    const response = await rig.ask('Which widgets are like W-1?');
    expect(response.json<{ refused?: { cause: string } }>().refused?.cause).toBe('unknown-intent');
    expect(rig.executor.calls.length).toBe(reads);
    expect(foundIn(response.body)).toBeUndefined();
    expect(foundIn(rig.stub.bodies.join(''))).toBeUndefined();
  });

  it('is answered by the assistant with no name of it in the answer, the stored turn or any request to the model', async () => {
    const before = rig.turnsKept();
    const response = await turnOnTheView(rig, [sentences(SEEN)]);
    expect(response.json<{ status: string }>().status).toBe('answered');
    const kept = await keptWith(rig, before);
    expect(kept).toContain(SEEN.text);
    expect(foundIn(rig.stub.bodies.join(''))).toBeUndefined();
    expect(foundIn(response.body)).toBeUndefined();
    expect(foundIn(kept)).toBeUndefined();
  });

  it('has what is of it left out of the view it sends, before any request to the model', async () => {
    const before = rig.stub.bodies.length;
    const response = await turnOnTheView(rig, [sentences(SEEN)], [...VIEW, ...STALE]);
    expect(response.json<{ status: string }>().status).toBe('answered');
    const [router = '', ...others] = rig.stub.bodies.slice(before);
    expect(router).toContain('W-1');
    expect(others.length).toBeGreaterThan(0);
    expect(foundIn([router, ...others].join(''), OF_STALE)).toBeUndefined();
    expect(foundIn(response.body, OF_STALE)).toBeUndefined();
  });

  it('is refused a view that repeats a reference, in the same words whether or not the person sees it, with no request to the model', async () => {
    const before = rig.stub.bodies.length;
    const refused: unknown[] = [];
    for (const key of [node('widget', 'W-1'), node('gadget', 'GT-1')]) {
      const response = await rig.turn('What is in view?', { viewElementKeys: [key, JSON.stringify(JSON.parse(key), null, 1)] });
      const { traceId: _traceId, ...error } = response.json<{ error: Record<string, unknown> }>().error;
      refused.push([response.statusCode, error]);
    }
    expect(refused[0]).toMatchObject([400, { code: 'INVALID_REQUEST' }]);
    expect(refused[1]).toEqual(refused[0]);
    expect(rig.stub.bodies.length).toBe(before);
  });

  it('gets a case summary with no name of it in the answer or any request to the model', async () => {
    rig.stub.script(JSON.stringify({ sentences: [SEEN] }));
    const before = rig.stub.bodies.length;
    const response = await rig.summary();
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(SEEN.text);
    expect(foundIn(rig.stub.bodies.slice(before).join(''))).toBeUndefined();
    expect(foundIn(response.body)).toBeUndefined();
  });

  it('gets a case summary that says nothing of a reference of it', async () => {
    rig.stub.script(JSON.stringify({ sentences: [SEEN] }));
    const before = rig.stub.bodies.length;
    const response = await rig.post('/v1/summary', { investigationId: rig.investigationId, sourceId: 'demo', entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], mask: false }, { 'idempotency-key': 'a-reference-of-a-hidden-type' });
    expect(response.statusCode).toBe(200);
    expect(foundIn(rig.stub.bodies.slice(before).join(''), /gadget|made_from|GT-1/i)).toBeUndefined();
    expect(foundIn(response.body, /gadget|made_from|GT-1/i)).toBeUndefined();
  });
});

/** A widget, a gadget and the relationship between them, all of shown types when the view was made. */
const LINKED = [node('widget', 'W-1'), node('widget', 'W-2'), node('gadget', 'GT-1'), JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-1'])];
const SINCE = /W-2|GT-1|L-1/;

/** The source once the second widget and the gadget have each gained the label of the hidden type: the statements of a restricted read leave out every row that holds one. */
const gainedVault: NonNullable<DeliveryRigOptions['tamper']> = (outcome) =>
  outcome.status !== 'rows' ? outcome : { ...outcome, rows: outcome.rows.filter((row) => !/"4:s:(?:W-2|GT-1)"/.test(JSON.stringify(row))) };

describe('an element of a shown type that has become hidden since the view was made', () => {
  const startWithVault = (options: DeliveryRigOptions = {}) =>
    start({
      ...options,
      vault: true,
      policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { entityTypes: ['vault'] } }),
      declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'vault']), relationshipTypes: new Set(['MADE_FROM', 'STORED_IN']) }),
    });

  it('is named to the model while a read still returns it, so that the case beside it says something', async () => {
    const rig = await startWithVault();
    await turnOnTheView(rig, [sentences(SEEN)], LINKED);
    const [router = ''] = rig.stub.bodies;
    for (const name of ['W-1', 'W-2', 'GT-1', 'L-1']) expect(router).toContain(name);
    await rig.stop();
  });

  it('is left out of the view until a read returns it, by its own ID and by a relationship to it', async () => {
    const rig = await startWithVault({ tamper: gainedVault });
    const response = await turnOnTheView(rig, [sentences(SEEN)], LINKED);
    expect(response.json<{ status: string }>().status).toBe('answered');
    const [router = '', ...others] = rig.stub.bodies;
    expect(router).toContain('W-1');
    expect(others.length).toBeGreaterThan(0);
    expect(foundIn([router, ...others].join(''), SINCE)).toBeUndefined();
    expect(foundIn(response.body, SINCE)).toBeUndefined();
    await rig.stop();
  });

  it('is in no request of a case summary asked for by its reference', async () => {
    const rig = await startWithVault({ tamper: gainedVault });
    rig.stub.script(JSON.stringify({ blocks: [sentences(SEEN)] }));
    const response = await rig.post('/v1/summary', { investigationId: rig.investigationId, sourceId: 'demo', entities: [el('widget', 'W-1'), el('widget', 'W-2'), el('gadget', 'GT-1')], mask: false }, { 'idempotency-key': 'gained-label-0000000001' });
    expect(rig.stub.bodies.length).toBeGreaterThan(0);
    expect(foundIn(rig.stub.bodies.join(''), SINCE)).toBeUndefined();
    expect(foundIn(response.body, SINCE)).toBeUndefined();
    await rig.stop();
  });

  it('is in no part of an agent run started from its reference, which reaches no model', async () => {
    const rig = await startWithVault({ tamper: gainedVault, agent: true });
    const runs = `/v1/agent/investigations/${rig.investigationId}/runs`;
    const started = await rig.post(runs, { sourceId: 'demo', selection: LINKED }, { 'idempotency-key': 'gained-label-run-000001' });
    const { runId } = started.json<{ runId: string }>();
    for (let wait = 0; wait < 500 && (await rig.get(`${runs}/${runId}`)).body.includes('"running"'); wait += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const answers = [(await rig.get(`${runs}/${runId}`)).body, (await rig.get(`${runs}/${runId}/result`)).body, (await rig.get(`${runs}/${runId}/checked-list`)).body];
    expect(answers[2]).toContain('"unit":"entities","count":{"quality":"exact","value":1}');
    expect(rig.stub.bodies).toEqual([]);
    expect(foundIn(answers.join(''), SINCE)).toBeUndefined();
    await rig.stop();
  });
});

type Asks = ReturnType<typeof recorder>['asks'];
type Sent = (rig: DeliveryRig, asks: Asks, extra: readonly string[]) => Promise<void>;

/** References a view or a selection made before may still hold and no read gives back: of a hidden type, and of an element gone from the source. */
const WITHHELD = [...STALE, node('widget', 'W-9')];
const SELECTABLE = [node('widget', 'W-1'), node('widget', 'W-2')];

/** Everything one request left: what was sent to the model, answered, recorded and stored. */
async function driven(begin: typeof start, options: DeliveryRigOptions, sent: Sent, extra: readonly string[]): Promise<Drive> {
  const durable: unknown[] = [];
  const queued: unknown[] = [];
  const rig = await begin({ ...options, queued: { record: async (event) => void queued.push(event) } }, { record: async (event) => void durable.push(event) });
  const { asks, answers } = recorder(() => 0);
  await sent(rig, asks, extra);
  await rig.recordsWritten();
  // the gate's record of a read says how many of the references asked for were not found: it is the record of the read, and no answer to the person
  const events: unknown = JSON.parse(JSON.stringify(rig.events, (key, value: unknown) => (key === 'missing' ? undefined : value)));
  const kept = { prompts: rig.stub.bodies, events, durable, queued, threads: JSON.parse(rig.threadsKept()) as unknown, records: rig.kept(), runs: rig.agentRuns.rows };
  await rig.stop();
  return { answers, kept };
}

const theTurnOnAView: Sent = async (rig, asks, extra) => {
  rig.stub.script('{"route":"view"}', '{"tool":"view","values":{}}', '{"done":true}', JSON.stringify({ blocks: [sentences(SEEN)] }));
  const keys = [...VIEW, ...extra];
  await asks('the turn', () => rig.turn('What is in view?', { viewElementKeys: keys, selectionKeys: keys }, true));
};

const theTurnOnNothingElse: Sent = async (rig, asks, extra) => {
  rig.stub.script('{"route":"view"}', '{"done":true}', JSON.stringify({ blocks: [sentences(SEEN)] }));
  await asks('the turn', () => rig.turn('What is in view?', { viewElementKeys: extra, selectionKeys: extra }, true));
};

const theVerdictOverview: Sent = async (rig, asks, extra) => {
  rig.stub.script('{"route":"refuse","cause":"verdict"}', JSON.stringify({ sentences: [SEEN] }));
  await asks('the verdict', () => rig.turn('Is W-1 guilty?', { viewElementKeys: [...VIEW, ...extra] }, true));
};

const refsOf = (keys: readonly string[]) => {
  const read = readViewKeys(keys, 'demo');
  if (!read.ok) throw new Error('the keys of the case are not view keys');
  return read.refs;
};

const theSummaryAndTheAnswerBesideIt: Sent = async (rig, asks, extra) => {
  rig.stub.script(JSON.stringify({ sentences: [SEEN] }), '{"route":"view"}', JSON.stringify({ sentences: [SEEN] }));
  const drafted = await asks('the summary', () => rig.post('/v1/summary', { investigationId: rig.investigationId, sourceId: 'demo', mask: false, ...refsOf([...SELECTABLE, ...extra]) }, { 'idempotency-key': 'summary-of-what-was-held' }));
  const { summaryToken } = drafted.json<{ summaryToken?: string }>();
  await asks('the turn', () => rig.turn('What is in view?', { viewElementKeys: [...VIEW, ...extra], summaryToken }, true));
};

const theAgentRun: Sent = async (rig, asks, extra) => {
  const runs = `/v1/agent/investigations/${rig.investigationId}/runs`;
  const started = await asks('the start', () => rig.post(runs, { sourceId: 'demo', selection: [...SELECTABLE, ...extra.filter((key) => refsOf([key]).derived.length === 0)] }, { 'idempotency-key': 'run-over-what-was-held' }));
  const { runId } = started.json<{ runId: string }>();
  for (let wait = 0; wait < 500 && (await rig.get(`${runs}/${runId}`)).body.includes('"running"'); wait += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  for (const part of ['', '/result', '/checked-list']) await asks(`the run${part}`, () => rig.get(`${runs}/${runId}${part}`));
};

describe('a request with references no read gives back', () => {
  it.each([
    ['a turn on a view', theTurnOnAView, {}, []],
    // the references are read to learn that none is returned, where a request without any reads nothing
    ['a turn on a view of nothing else', theTurnOnNothingElse, {}, ['events']],
    ['a verdict overview', theVerdictOverview, {}, []],
    ['a case summary and the answer beside it', theSummaryAndTheAnswerBesideIt, {}, []],
    ['an agent run', theAgentRun, { agent: true }, []],
  ] as const)('leaves, for a person a type is hidden from, what the same request without them leaves: %s', async (_name, sent, options, ofTheRead) => {
    const without = await driven(startHiding, options, sent, []);
    const beside = await driven(startHiding, options, sent, WITHHELD);
    expect(without.answers.map((answer) => answer.status)).not.toContain(500);
    expect(differing(without, beside)).toEqual([...ofTheRead]);
  });

  it.each([
    ['a turn on a view', theTurnOnAView, {}],
    ['a case summary and the answer beside it', theSummaryAndTheAnswerBesideIt, {}],
    ['an agent run', theAgentRun, { agent: true }],
  ] as const)('is told apart from it for a person nothing is hidden from, so that the case above says something: %s', async (_name, sent, options) => {
    expect(differing(await driven(start, options, sent, []), await driven(start, options, sent, WITHHELD))).not.toEqual([]);
  });
});

describe('a name of a hidden type the model repeats from instructions that name it', () => {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-hidden-prompts-'));
  const prompt = join(folder, 'prompt.md');
  writeFileSync(prompt, 'Say what is connected. A gadget is what widgets are made from.\n');
  let rig: DeliveryRig;
  beforeAll(async () => {
    rig = await startHiding({ instructions: 'Choose the intent that answers the question. A gadget is what widgets are made from.', env: { NEBURYX_SUMMARY_PROMPT_FILE: prompt, NEBURYX_ASSISTANT_VIEW_PROMPT_FILE: prompt } });
  });
  afterAll(async () => {
    await rig.stop();
    rmSync(folder, { recursive: true, force: true });
  });

  it.each([
    ['a sentence', [sentences(SAID, SEEN)], 'answered'],
    ['a list label', [{ kind: 'list', label: 'gadget', items: [SEEN] }], 'answered'],
    ['a list item', [{ kind: 'list', label: 'Details', items: [{ text: 'gadget', cites: ['n1'] }, SEEN] }], 'answered'],
    ['a table cell', [{ kind: 'table', columns: ['widget'], rows: [{ cells: ['gadget'], cites: ['n1'] }, { cells: ['W-1'], cites: ['n1'] }] }], 'not-answered'],
    ['a table column', [{ kind: 'table', columns: ['gadget'], rows: [{ cells: ['W-1'], cites: ['n1'] }] }], 'not-answered'],
  ])('keeps %s that uses it out of an answer from the view and of the stored turn', async (_field, blocks, status) => {
    const before = rig.stub.bodies.length;
    const turns = rig.turnsKept();
    const response = await turnOnTheView(rig, blocks);
    expect(rig.stub.bodies.slice(before).join('')).toContain('A gadget is what widgets are made from');
    expect(response.statusCode).toBe(200);
    expect(foundIn(response.body)).toBeUndefined();
    expect(response.json<{ status: string }>().status).toBe(status);
    const kept = await keptWith(rig, turns);
    // a table that used it is dropped whole, so nothing of the answer is left to find
    if (status === 'answered') expect([response.body, kept].filter((text) => text.includes(SEEN.text))).toHaveLength(2);
    expect(foundIn(kept)).toBeUndefined();
  });

  it('keeps a sentence that uses it out of a case summary', async () => {
    rig.stub.script(JSON.stringify({ sentences: [SAID, SEEN] }));
    const before = rig.stub.bodies.length;
    const response = await rig.summary();
    expect(rig.stub.bodies.slice(before).join('')).toContain('A gadget is what widgets are made from');
    expect(response.body).toContain(SEEN.text);
    expect(foundIn(response.body)).toBeUndefined();
  });
});

describe('a person the policy masks', () => {
  const NAME = /Ana Silva/;
  let rig: DeliveryRig;
  beforeAll(async () => {
    rig = await start({ policy: createRolePolicy(), principals: { resolve: async () => ({ id: LOCAL_PRINCIPAL.id, displayName: 'Synthetic Person', role: 'investigator', grants: [{ sourceId: 'demo', viewSensitive: false }], grantsVersion: 0 }) } });
  });
  afterAll(async () => {
    await rig.stop();
  });

  it('gets no marked value in an answer to a question, though the request asks for no mask', async () => {
    rig.stub.script('{"intent":"widgetById","entities":{"id":"W-1"}}');
    const response = await rig.ask('Which widget is W-1?');
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('W-1');
    expect(foundIn(response.body, NAME)).toBeUndefined();
  });

  it('gets no marked value from the assistant, and none is sent to the model or stored', async () => {
    const before = rig.stub.bodies.length;
    const turns = rig.turnsKept();
    const response = await turnOnTheView(rig, [sentences(SEEN)]);
    expect(response.json<{ status: string }>().status).toBe('answered');
    const kept = await keptWith(rig, turns);
    expect(kept).toContain(SEEN.text);
    expect(foundIn(rig.stub.bodies.slice(before).join(''), NAME)).toBeUndefined();
    expect(foundIn(response.body, NAME)).toBeUndefined();
    expect(foundIn(kept, NAME)).toBeUndefined();
  });

  it('gets a case summary with no marked value in it or in what was sent for it', async () => {
    rig.stub.script(JSON.stringify({ sentences: [SEEN] }));
    const before = rig.stub.bodies.length;
    const response = await rig.summary();
    expect(response.statusCode).toBe(200);
    expect(foundIn(rig.stub.bodies.slice(before).join(''), NAME)).toBeUndefined();
    expect(foundIn(response.body, NAME)).toBeUndefined();
  });
});
