import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entityViewKey } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDeliveryRig, type DeliveryRig, type DeliveryRigOptions } from '../testing/ai-delivery-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { el } from '../testing/export-rig.js';

const HIDDEN = /gadget|made_from/i;
const VIEW = [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })];
const SEEN = { text: 'W-1 is a widget.', cites: ['n1'] };
const SAID = { text: 'W-1 is a gadget.', cites: ['n1'] };

const start = (options: DeliveryRigOptions = {}) => startDeliveryRig({ sink: { record: async () => undefined } }, options);
const startHiding = (options: DeliveryRigOptions = {}) =>
  start({
    ...options,
    policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { entityTypes: ['gadget'] } }),
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']) }),
  });

function turnOnTheView(rig: DeliveryRig, blocks: readonly unknown[]) {
  rig.stub.script('{"route":"view"}', '{"tool":"view","values":{}}', '{"done":true}', JSON.stringify({ blocks }));
  return rig.turn('What is in view?', { viewElementKeys: VIEW });
}

const sentences = (...all: readonly unknown[]) => ({ kind: 'sentences', sentences: all });

const foundIn = (text: string, names: RegExp = HIDDEN): string | undefined => names.exec(text)?.[0];

describe('the model requests of a turn of a person nothing is hidden from', () => {
  it('name the type the cases below hide, so that its absence there says something', async () => {
    const rig = await start();
    await turnOnTheView(rig, [sentences(SEEN)]);
    expect(rig.stub.bodies.join('')).toMatch(HIDDEN);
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
    const response = await turnOnTheView(rig, [sentences(SEEN)]);
    expect(response.json<{ status: string }>().status).toBe('answered');
    await rig.threadWritten(1);
    expect(rig.threadsKept()).toContain(SEEN.text);
    expect(foundIn(rig.stub.bodies.join(''))).toBeUndefined();
    expect(foundIn(response.body)).toBeUndefined();
    expect(foundIn(rig.threadsKept())).toBeUndefined();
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

  it('gets a case summary that takes a reference of it as one that could not be read', async () => {
    rig.stub.script(JSON.stringify({ sentences: [SEEN] }));
    const before = rig.stub.bodies.length;
    const response = await rig.post('/v1/summary', { investigationId: rig.investigationId, sourceId: 'demo', entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], mask: false }, { 'idempotency-key': 'a-reference-of-a-hidden-type' });
    expect(response.statusCode).toBe(200);
    expect(foundIn(rig.stub.bodies.slice(before).join(''), /gadget|made_from|GT-1/i)).toBeUndefined();
    expect(foundIn(response.body, /gadget|made_from|GT-1/i)).toBeUndefined();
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
    ['a sentence', [sentences(SAID, SEEN)]],
    ['a list label', [{ kind: 'list', label: 'gadget', items: [SEEN] }]],
    ['a list item', [{ kind: 'list', label: 'Details', items: [{ text: 'gadget', cites: ['n1'] }, SEEN] }]],
    ['a table cell', [{ kind: 'table', columns: ['widget'], rows: [{ cells: ['gadget'], cites: ['n1'] }, { cells: ['W-1'], cites: ['n1'] }] }]],
    ['a table column', [{ kind: 'table', columns: ['gadget'], rows: [{ cells: ['W-1'], cites: ['n1'] }] }]],
  ])('keeps %s that uses it out of an answer from the view and of the stored turn', async (_field, blocks) => {
    const before = rig.stub.bodies.length;
    const response = await turnOnTheView(rig, blocks);
    expect(rig.stub.bodies.slice(before).join('')).toContain('A gadget is what widgets are made from');
    expect(response.statusCode).toBe(200);
    expect(foundIn(response.body)).toBeUndefined();
    expect(foundIn(rig.threadsKept())).toBeUndefined();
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
    const response = await turnOnTheView(rig, [sentences(SEEN)]);
    expect(response.json<{ status: string }>().status).toBe('answered');
    await rig.threadWritten(1);
    expect(foundIn(rig.stub.bodies.slice(before).join(''), NAME)).toBeUndefined();
    expect(foundIn(response.body, NAME)).toBeUndefined();
    expect(foundIn(rig.threadsKept(), NAME)).toBeUndefined();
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
