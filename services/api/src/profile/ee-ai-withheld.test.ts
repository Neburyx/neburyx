import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entityViewKey, readViewKeys, type AuditEvent } from '@neburyx/contracts';
import { runEventsOf, runTraceOf } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startDeliveryRig, type DeliveryRig, type DeliveryRigOptions } from '../testing/ai-delivery-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { ANSWER, DONE, ROUTE_TO_W1 } from '../testing/ai-delivery-paths.js';
import { differing, holding, outcomes, recorder, type Drive } from '../testing/observed.js';
import { fixtureList, makeWatchlistsFolder } from '../testing/watchlists.js';
import { loadWatchlists } from '../watchlists/load.js';
import { el } from '../testing/export-rig.js';

const HIDDEN = /gadget|made_from/i;
const node = (entityType: string, stableId: string) => entityViewKey({ sourceId: 'demo', entityType, stableId });
const VIEW = [node('widget', 'W-1')];
/** What a view made before a type was hidden still holds: a record of it, a relationship to it and a derived link through it. */
const STALE = [node('gadget', 'GT-1'), JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'M-1']), JSON.stringify(['edge', 'demo', 'derived', 'gadget-sharers', node('widget', 'W-1'), node('widget', 'W-2')])];
const OF_STALE = /gadget|made_from|GT-1|M-1/i;
const SEEN = { text: 'W-1 is a widget.', cites: ['n1'] };
const SAID = { text: 'W-1 is a gadget.', cites: ['n1'] };
const HEAVY_MESSAGE = 'Show W-1 and the widgets that share a gadget with it';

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

/** The turn last stored, of all the threads as stored. */
const lastTurn = (threads: string): string => JSON.stringify((JSON.parse(threads) as readonly { readonly turns: readonly unknown[] }[]).flatMap((thread) => thread.turns).at(-1));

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

  it('gets it so from a classifier that names it though it was not offered, with no read of the source', async () => {
    const named = await startHiding({ askClassifier: { availability: () => ({ available: true }), classify: () => Promise.resolve({ ok: true, intent: 'sharedGadget', entities: { id: 'W-1' } }) } });
    const reads = named.executor.calls.length;
    const response = await named.ask('Which widgets are like W-1?');
    expect(response.json<{ refused?: { cause: string } }>().refused?.cause).toBe('unknown-intent');
    expect(named.executor.calls.length).toBe(reads);
    expect(foundIn(response.body)).toBeUndefined();
    await named.stop();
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

  it('takes a confirmation from a canvas that has since dropped what is of the hidden type, or come to hold it', async () => {
    const rig = await startWithVault();
    const held = [...VIEW, node('vault', 'V-1')];
    for (const [asked, confirmed] of [[held, VIEW], [VIEW, held]] as const) {
      rig.stub.script(ROUTE_TO_W1, '{"tool":"sharedGadget","values":{"id":"W-1"}}', DONE, ANSWER);
      const question = await rig.turn(HEAVY_MESSAGE, { viewElementKeys: asked });
      const { status, pendingId, plan } = question.json<{ status: string; pendingId?: string; plan?: unknown }>();
      expect(status).toBe('confirmation');
      const response = await rig.turn(HEAVY_MESSAGE, { viewElementKeys: confirmed, confirmation: { pendingId, plan, decision: 'confirm' } });
      expect(response.json<{ status: string }>().status).toBe('answered');
    }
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

const VISIBLE = [node('widget', 'W-1'), node('widget', 'W-2'), node('gadget', 'GT-1'), JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-1'])];
/** References a view or a selection made before may still hold and no read gives back: of a hidden type, and of elements gone from the source. */
const WITHHELD = [
  node('vault', 'V-1'),
  JSON.stringify(['edge', 'demo', 'stored', 'STORED_IN', 'widget', 'vault', 'S-1']),
  node('widget', 'W-9'),
  JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-9']),
];

const LINKED_SENTENCE = { text: 'W-1 is made from GT-1.', cites: ['e1'] };
/** Of the two widgets: the notes keep a sentence with a count, and the file of a restricted person keeps only one without a figure. */
const COUNTED = { text: '2 widgets are listed.', cites: ['n2', 'n3'] };
const UNCOUNTED = { text: 'The widgets are listed.', cites: ['n2', 'n3'] };

const overVault: DeliveryRigOptions = { vault: true, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'vault']), relationshipTypes: new Set(['MADE_FROM', 'STORED_IN']) }) };
const hidingVault: DeliveryRigOptions = { ...overVault, policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { entityTypes: ['vault'] } }) };

const LIST_ACTIONS: ReadonlySet<string> = new Set(['agent.run.started', 'agent.run.closed', 'assistant.turn.step']);

async function driven(options: DeliveryRigOptions, sent: Sent, extra: readonly string[], unwritten: readonly string[] = []): Promise<Drive> {
  const durable: AuditEvent[] = [];
  const queued: unknown[] = [];
  const rig = await start(
    {
      ...options,
      queued: { record: async (event) => void queued.push(event) },
      runEvents: async (runId) => runEventsOf(runId, durable.filter((event) => event.traceId === runTraceOf(runId) && LIST_ACTIONS.has(event.action)).map(({ action, detail }) => ({ action, detail }))),
    },
    {
      record: async (event) => {
        if (unwritten.includes(event.action)) throw new Error('the store is down');
        durable.push(event);
      },
    },
  );
  const { asks, answers } = recorder(() => 0);
  await sent(rig, asks, extra);
  expect(await rig.recordsWritten()).toBe(0);
  // the gate's record of a read says how many of the references asked for were not found: it is the record of the read, and no answer to the person
  const events: unknown = JSON.parse(JSON.stringify(rig.events, (key, value: unknown) => (key === 'missing' ? undefined : value)));
  const kept = { prompts: rig.stub.bodies, events, durable, queued, threads: JSON.parse(rig.threadsKept()) as unknown, records: rig.kept(), runs: rig.agentRuns.rows };
  await rig.stop();
  return { answers, kept };
}

const refsOf = (keys: readonly string[]) => {
  const read = readViewKeys(keys, 'demo');
  if (!read.ok) throw new Error('the keys of the case are not view keys');
  return read.refs;
};

const theTurnOnAView: Sent = async (rig, asks, extra) => {
  rig.stub.script('{"route":"view"}', '{"tool":"view","values":{}}', '{"done":true}', JSON.stringify({ blocks: [sentences(SEEN)] }));
  const keys = [...VISIBLE, ...extra];
  await asks('the turn', () => rig.turn('What is in view?', { viewElementKeys: keys, selectionKeys: keys }, true));
};

const theTurnOnNothingElse: Sent = async (rig, asks, extra) => {
  rig.stub.script('{"route":"view"}', '{"done":true}', JSON.stringify({ blocks: [sentences(SEEN)] }));
  await asks('the turn', () => rig.turn('What is in view?', { viewElementKeys: extra, selectionKeys: extra }, true));
};

const theVerdictOverview: Sent = async (rig, asks, extra) => {
  rig.stub.script('{"route":"refuse","cause":"verdict"}', JSON.stringify({ sentences: [LINKED_SENTENCE] }));
  await asks('the verdict', () => rig.turn('Is W-1 guilty?', { viewElementKeys: [...VISIBLE, ...extra] }, true));
};

const draftOf = async (rig: DeliveryRig, asks: Asks, extra: readonly string[]): Promise<string> => {
  const drafted = await asks('the summary', () => rig.post('/v1/summary', { investigationId: rig.investigationId, sourceId: 'demo', mask: false, ...refsOf([...VISIBLE, ...extra]) }, { 'idempotency-key': 'summary-of-what-was-held' }));
  const { summaryToken } = drafted.json<{ summaryToken?: string }>();
  if (summaryToken === undefined) throw new Error(`no draft: ${drafted.body.slice(0, 300)}`);
  return summaryToken;
};

const theSummaryAndTheAnswerBesideIt: Sent = async (rig, asks, extra) => {
  // the draft lists the gadget first, and a sentence that names an element it does not cite states a number
  rig.stub.script(JSON.stringify({ sentences: [{ ...SEEN, cites: ['n2'] }] }), '{"route":"view"}', JSON.stringify({ sentences: [SEEN] }));
  const summaryToken = await draftOf(rig, asks, extra);
  await asks('the turn', () => rig.turn('What is in view?', { viewElementKeys: [...VISIBLE, ...extra], summaryToken }, true));
};

const theNotesOfASummary: Sent = async (rig, asks, extra) => {
  rig.stub.script(JSON.stringify({ sentences: [COUNTED] }));
  const summaryToken = await draftOf(rig, asks, extra);
  await asks('the copy', () => rig.copy(summaryToken, 1));
  await asks('the notes', () => rig.get(rig.notesUrl));
};

const theExportWithASummary: Sent = async (rig, asks, extra) => {
  rig.stub.script(JSON.stringify({ sentences: [UNCOUNTED] }));
  const summaryToken = await draftOf(rig, asks, extra);
  const { entities, edges, derived } = refsOf([...VISIBLE, ...extra]);
  const made = await asks('the export', () => rig.post(`/v1/investigations/${rig.investigationId}/exports`, { kind: 'view', format: 'json', entities, edges, derived, mask: false, summaryToken }, { 'idempotency-key': 'export-of-what-was-held' }));
  await asks('the file', () => rig.get(`/v1/exports/${made.json<{ id?: string }>().id}/download`));
};

const theClarification: Sent = async (rig, asks, extra) => {
  rig.stub.script('{"route":"ask","intent":"widgetById","entities":{},"elements":{"id":"c9"}}');
  const keys = [...VISIBLE, ...extra];
  const asked = await asks('the question', () => rig.turn('and what else about it?', { viewElementKeys: keys }));
  const choice = asked.json<{ candidates?: { choice: unknown }[] }>().candidates?.[0]?.choice;
  await asks('the choice', () => rig.post('/v1/assistant/turns', { sourceId: 'demo', investigationId: rig.investigationId, viewElementKeys: keys, choice }));
};

const theConfirmation: Sent = async (rig, asks, extra) => {
  rig.stub.script(ROUTE_TO_W1, '{"tool":"sharedGadget","values":{"id":"W-1"}}', DONE, ANSWER);
  const view = { viewElementKeys: [...VISIBLE, ...extra] };
  const asked = await asks('the question', () => rig.turn(HEAVY_MESSAGE, view));
  const { pendingId, plan } = asked.json<{ pendingId?: string; plan?: unknown }>();
  await asks('the confirmation', () => rig.turn(HEAVY_MESSAGE, { ...view, confirmation: { pendingId, plan, decision: 'confirm' } }));
};

const finishedRun = async (rig: DeliveryRig, asks: Asks, extra: readonly string[]): Promise<string> => {
  const runs = `/v1/agent/investigations/${rig.investigationId}/runs`;
  const started = await asks('the start', () => rig.post(runs, { sourceId: 'demo', selection: [...VISIBLE, ...extra] }, { 'idempotency-key': 'run-over-what-was-held' }));
  const { runId } = started.json<{ runId?: string }>();
  if (runId === undefined) throw new Error(`no run: ${started.body.slice(0, 300)}`);
  for (let wait = 0; wait < 500 && (await rig.get(`${runs}/${runId}`)).body.includes('"running"'); wait += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  for (const part of ['', '/result', '/checked-list']) await asks(`the run${part}`, () => rig.get(`${runs}/${runId}${part}`));
  return runId;
};

const theAgentRun: Sent = async (rig, asks, extra) => void (await finishedRun(rig, asks, extra));

const readBack = (sent: Sent): Sent => async (rig, asks, extra) => {
  await sent(rig, asks, extra);
  await rig.threadWritten(0);
  const investigation = `/v1/investigations/${rig.investigationId}`;
  for (const [name, url] of READS(rig.threadUrl, rig.notesUrl, investigation)) await asks(name, () => rig.get(url));
};

const READS = (thread: string, notes: string, investigation: string): readonly (readonly [string, string])[] => [
  ['the thread read back', thread],
  ['the threads read back', '/v1/assistant/threads'],
  ['the investigation read back', investigation],
  ['the investigations read back', '/v1/investigations'],
  ['the notes read back', notes],
  ['the list read back', `${investigation}/checked-list`],
];
const READ_BACK: ReadonlySet<string> = new Set(READS('', '', '').map(([name]) => name));

function hashesOfSent(kept: Drive['kept']): string[] {
  const found = new Set<string>();
  JSON.stringify(kept, (key, value: unknown) => {
    if (key === 'elementsSha256' && typeof value === 'string') found.add(value);
    if (key === 'parameters' && Array.isArray(value)) {
      const listed: readonly unknown[] = value;
      for (const each of listed) if (typeof each === 'object' && each !== null && 'sha256' in each && typeof each.sha256 === 'string') found.add(each.sha256);
    }
    return value;
  });
  return [...found];
}

const theSavedList: Sent = async (rig, asks, extra) => {
  const runId = await finishedRun(rig, asks, extra);
  await asks('the save', () => rig.post(`/v1/investigations/${rig.investigationId}/checked-lists`, { runId }));
  await asks('the saved list', () => rig.get(`/v1/investigations/${rig.investigationId}/checked-list`));
};

const theScreening: Sent = async (rig, asks, extra) => {
  rig.stub.script(ROUTE_TO_W1, '{"tool":"screen_list","values":{"elements":["r1"]}}', DONE, ANSWER);
  const turn = await asks('the turn', () => rig.turn('Screen W-1', { viewElementKeys: [...VISIBLE, ...extra] }));
  const screeningId = /"screeningId":"([^"]+)"/.exec(turn.body)?.[1];
  await asks('the screening', () => rig.get(`/v1/investigations/${rig.investigationId}/screenings/${screeningId}`));
};

const screened = (): DeliveryRigOptions => ({
  watchlists: loadWatchlists(makeWatchlistsFolder({ 'a-list.json': JSON.stringify(fixtureList()) }, ['a-list.json'])).registry,
  widgetMapping: { screening: { names: ['ownerName'] } },
});

const RUN_READ = ['the start: 200', 'the run: 200 finished', 'the run/result: 200 finished', 'the run/checked-list: 200'];

/** What the request left for the person to read again: the turns of the thread, the notes of the draft and a saved checked list. */
interface Stored {
  readonly turns: number;
  readonly notes: number;
  readonly list: boolean;
}

interface Pair {
  readonly name: string;
  readonly sent: Sent;
  readonly stored: Stored;
  readonly options?: () => DeliveryRigOptions;
  readonly ends: readonly string[];
  /** Text only the behavior itself puts in an answer, so that two requests that stop early alike do not pass. */
  readonly reached: string;
  readonly ofTheRead?: readonly string[];
  readonly unwritten?: readonly string[];
}

const PAIRS: readonly Pair[] = [
  { name: 'a turn on a view', sent: theTurnOnAView, stored: { turns: 1, notes: 0, list: false }, ends: ['the turn: 200 answered'], reached: SEEN.text },
  // the references are read to learn that none is returned, where a request without any reads nothing
  { name: 'a turn on a view of nothing else', sent: theTurnOnNothingElse, stored: { turns: 1, notes: 0, list: false }, ends: ['the turn: 200 not-answered'], reached: '"status":"not-answered"', ofTheRead: ['events'] },
  { name: 'a verdict overview', sent: theVerdictOverview, stored: { turns: 1, notes: 0, list: false }, ends: ['the verdict: 200 answered'], reached: LINKED_SENTENCE.text },
  { name: 'a case summary and the answer beside it', sent: theSummaryAndTheAnswerBesideIt, stored: { turns: 1, notes: 0, list: false }, ends: ['the summary: 200 ok', 'the turn: 200 answered'], reached: SEEN.text },
  { name: 'AI notes copied from a summary and read back', sent: theNotesOfASummary, stored: { turns: 0, notes: 1, list: false }, ends: ['the summary: 200 ok', 'the copy: 200', 'the notes: 200'], reached: '"copied":1,"notCopied":0' },
  { name: 'an export with a summary and its file', sent: theExportWithASummary, stored: { turns: 0, notes: 0, list: false }, ends: ['the summary: 200 ok', 'the export: 201 ready', 'the file: 200'], reached: `"text": "${UNCOUNTED.text}"` },
  { name: 'a clarification and its choice', sent: theClarification, stored: { turns: 1, notes: 0, list: false }, ends: ['the question: 200 clarification', 'the choice: 200 answered'], reached: '"candidates":[' },
  { name: 'a confirmation and the step after it', sent: theConfirmation, stored: { turns: 2, notes: 0, list: false }, ends: ['the question: 200 confirmation', 'the confirmation: 200 answered'], reached: '"pendingId":' },
  { name: 'an agent run', sent: theAgentRun, options: () => ({ agent: true }), stored: { turns: 0, notes: 0, list: false }, ends: RUN_READ, reached: '"unit":"entities","count":{"quality":"exact","value":3}' },
  { name: 'an agent run whose record was not kept', sent: theAgentRun, options: () => ({ agent: true }), unwritten: ['agent.run.closed'], stored: { turns: 0, notes: 0, list: false }, ends: ['the start: 200', 'the run: 200 failed', 'the run/result: 404 NOT_FOUND', 'the run/checked-list: 200'], reached: '"source":"audit"' },
  { name: 'a checked list saved and read back', sent: theSavedList, options: () => ({ agent: true }), stored: { turns: 0, notes: 0, list: true }, ends: [...RUN_READ, 'the save: 201', 'the saved list: 200'], reached: '"listId":' },
  { name: 'a screening and its results', sent: theScreening, options: screened, stored: { turns: 1, notes: 0, list: false }, ends: ['the turn: 200 answered', 'the screening: 200'], reached: '"partlyScreened":{"quality":"exact","value":1' },
];

const bodiesOf = (drive: Drive): string => drive.answers.map((answer) => answer.body).join('\n');

const followUp = z.looseObject({
  turns: z.array(z.unknown()).optional(),
  items: z.array(z.looseObject({ turns: z.number().optional() })).optional(),
  investigation: z.looseObject({}).optional(),
  entries: z.array(z.unknown()).optional(),
  list: z.looseObject({}).optional(),
});

/** What each follow-up read answered, so that two reads made before anything was stored, or refused alike, do not pass. */
function readAgain(drive: Drive) {
  const read = (name: string) => {
    const answer = drive.answers.find((each) => each.name === name);
    if (answer === undefined) throw new Error(`not asked: ${name}`);
    return { status: answer.status, ...followUp.parse(JSON.parse(answer.body)) };
  };
  const all = [...READ_BACK].map(read);
  const [thread, threads, investigation, investigations, notes, list] = all;
  return {
    statuses: all.map((each) => each.status),
    turns: thread?.turns?.length,
    threads: threads?.items?.map((item) => item.turns),
    investigation: investigation?.investigation !== undefined,
    investigations: investigations?.items?.length,
    notes: notes?.entries?.length,
    list: list?.list !== undefined,
  };
}

const readAs = ({ turns, notes, list }: Stored) => ({
  statuses: [200, 200, 200, 200, 200, list ? 200 : 404],
  turns,
  threads: turns === 0 ? [] : [turns],
  investigation: true,
  investigations: 1,
  notes,
  list,
});

/** Where the requests to the model and the answers of one drive hold a hash its own trail holds, looked for before anything in them is replaced for comparing. */
const hashesFoundIn = (drive: Drive): string[] => holding(hashesOfSent(drive.kept), { answers: drive.answers, kept: { prompts: drive.kept.prompts } });

describe('a request with references no read gives back', () => {
  it.each(PAIRS)('leaves, for a person a type is hidden from, what the same request without them leaves: $name', async ({ sent, options, ends, reached, ofTheRead = [], unwritten }) => {
    const without = await driven({ ...hidingVault, ...options?.() }, sent, [], unwritten);
    const beside = await driven({ ...hidingVault, ...options?.() }, sent, WITHHELD, unwritten);
    expect(outcomes(without)).toEqual(ends);
    expect(outcomes(beside)).toEqual(ends);
    expect(bodiesOf(without)).toContain(reached);
    const moved = differing(without, beside);
    expect(moved, `differs without the references in: ${moved.join(', ')};`).toEqual(ofTheRead);
  });

  it('has a hash of what was sent in the trail of the requests that record one, so that the case below looks for something', async () => {
    for (const name of ['a case summary and the answer beside it', 'an agent run', 'a screening and its results']) {
      const pair = PAIRS.find((each) => each.name === name);
      if (pair === undefined) throw new Error(`no pair: ${name}`);
      const drive = await driven({ ...hidingVault, ...pair.options?.() }, pair.sent, WITHHELD);
      expect(hashesOfSent(drive.kept), name).not.toEqual([]);
    }
  });

  it('finds a hash of what was sent that a request to the model holds, so that the case below can fail', async () => {
    const drive = await driven(hidingVault, theSummaryAndTheAnswerBesideIt, WITHHELD);
    const [hash] = hashesOfSent(drive.kept);
    if (hash === undefined) throw new Error('the trail holds no hash');
    const planted = { ...drive, kept: { ...drive.kept, prompts: [drive.kept.prompts, `{"elementsSha256":"${hash}"}`] } };
    expect(holding([hash], { answers: planted.answers, kept: {} }), 'in the answers alone').toEqual([]);
    expect(hashesFoundIn(planted)).toEqual(['prompts']);
  });

  it('tells follow-up reads that reach no stored work from reads that do, though two of them compare equal', async () => {
    const nothingSent: Sent = async () => {};
    const without = await driven(hidingVault, readBack(nothingSent), []);
    const beside = await driven(hidingVault, readBack(nothingSent), WITHHELD);
    expect(differing(without, beside, READ_BACK)).toEqual([]);
    expect(readAgain(without)).not.toEqual(readAs({ turns: 1, notes: 0, list: false }));
  });

  it('tells a follow-up read that is refused from one that is answered', async () => {
    const drive = await driven(hidingVault, readBack(theTurnOnAView), []);
    const stored = readAs({ turns: 1, notes: 0, list: false });
    expect(readAgain(drive)).toEqual(stored);
    const refused = { ...drive, answers: drive.answers.map((answer) => (answer.name === 'the investigation read back' ? { ...answer, status: 404, body: '{"error":{"code":"NOT_FOUND"}}' } : answer)) };
    expect(readAgain(refused)).not.toEqual(stored);
  });

  it.each(PAIRS)('gives back by no route a figure or a hash the trail holds of what was sent: $name', async ({ sent, options, stored, unwritten }) => {
    const without = await driven({ ...hidingVault, ...options?.() }, readBack(sent), [], unwritten);
    const beside = await driven({ ...hidingVault, ...options?.() }, readBack(sent), WITHHELD, unwritten);
    expect(readAgain(without)).toEqual(readAs(stored));
    expect(readAgain(beside)).toEqual(readAs(stored));
    expect(differing(without, beside, READ_BACK)).toEqual([]);
    expect(hashesFoundIn(without)).toEqual([]);
    expect(hashesFoundIn(beside)).toEqual([]);
  });

  it.each([
    { name: 'a turn on a view', sent: theTurnOnAView, options: {}, mark: '4 references could not be read' },
    { name: 'a case summary and the answer beside it', sent: theSummaryAndTheAnswerBesideIt, options: {}, mark: '4 references could not be read' },
    { name: 'an agent run', sent: theAgentRun, options: { agent: true }, mark: '"notDone":["incomplete"]' },
  ])('says so to a person nothing is hidden from, so that the case above says something: $name', async ({ sent, options, mark }) => {
    const without = await driven({ ...overVault, ...options }, sent, []);
    const beside = await driven({ ...overVault, ...options }, sent, WITHHELD);
    expect(bodiesOf(without)).not.toContain(mark);
    expect(bodiesOf(beside)).toContain(mark);
  });
});

describe('instructions of the operator that name a type hidden from the person, and a draft that uses its name', () => {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-hidden-prompts-'));
  const prompt = join(folder, 'prompt.md');
  writeFileSync(prompt, 'Say what is connected. A gadget is what widgets are made from.\n');
  const WRITTEN = 'A gadget is what widgets are made from';
  let rig: DeliveryRig;
  beforeAll(async () => {
    rig = await startHiding({ instructions: 'Choose the intent that answers the question. A gadget is what widgets are made from.', env: { NEBURYX_SUMMARY_PROMPT_FILE: prompt, NEBURYX_ASSISTANT_VIEW_PROMPT_FILE: prompt } });
  });
  afterAll(async () => {
    await rig.stop();
    rmSync(folder, { recursive: true, force: true });
  });

  /** A text with the ids and times of its request taken out and the name the draft used written as one word, so that what two names lead to can be compared. */
  const alike = (text: string, name: string): string =>
    text
      .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '<id>')
      .replaceAll(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, '<at>')
      .replaceAll(new RegExp(name, 'giu'), '<name>');

  it.each<[string, (name: string) => readonly unknown[]]>([
    ['a sentence', (name) => [sentences({ text: `W-1 is a ${name}.`, cites: ['n1'] }, SEEN)]],
    ['a list label', (name) => [{ kind: 'list', label: name, items: [SEEN] }]],
    ['a list item', (name) => [{ kind: 'list', label: 'Details', items: [{ text: name, cites: ['n1'] }, SEEN] }]],
    ['a table cell', (name) => [{ kind: 'table', columns: ['widget'], rows: [{ cells: [name], cites: ['n1'] }, { cells: ['W-1'], cites: ['n1'] }] }]],
    ['a table column', (name) => [{ kind: 'table', columns: [name], rows: [{ cells: ['W-1'], cites: ['n1'] }] }]],
  ])('send no part of the instructions, and give for %s the answer and the stored turn of a name nothing declares', async (_field, blocksOf) => {
    const drafted = async (name: string) => {
      const before = rig.stub.bodies.length;
      const turns = rig.turnsKept();
      const response = await turnOnTheView(rig, blocksOf(name));
      expect(rig.stub.bodies.slice(before).join('')).not.toContain(WRITTEN);
      expect(response.statusCode).toBe(200);
      // only the turn just made is compared: the thread holds the earlier ones too
      return { answer: alike(response.body, name), kept: alike(lastTurn(await keptWith(rig, turns)), name) };
    };
    expect(await drafted('gadget')).toEqual(await drafted('doodad'));
  });

  it('send no part of the instructions for a case summary, and draft it as for a name nothing declares', async () => {
    const drafted = async (name: string) => {
      rig.stub.script(JSON.stringify({ sentences: [{ text: `W-1 is a ${name}.`, cites: ['n1'] }, SEEN] }));
      const before = rig.stub.bodies.length;
      const response = await rig.summary();
      expect(rig.stub.bodies.slice(before).join('')).not.toContain(WRITTEN);
      expect(response.statusCode).toBe(200);
      const { summaryToken: _token, ...body } = response.json<Record<string, unknown>>();
      return alike(JSON.stringify(body), name);
    };
    expect(await drafted('gadget')).toBe(await drafted('doodad'));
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
