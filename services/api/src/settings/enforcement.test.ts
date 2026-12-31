import type { SettingKey } from '@neburyx/contracts';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { REPLAY_AUDIT_ACTION } from '../audit/delivery.js';
import { selectiveWriter, startDeliveryRig, type DeliveryRig } from '../testing/ai-delivery-rig.js';
import type { SavedSettings } from '../db/settings-repository.js';
import { createSwitchLook } from './switches.js';

/** A saved settings table a test changes, read as the application reads the real one. */
function savedSettings() {
  let saved: SavedSettings = {};
  let broken = false;
  let pending: { after: number; key: SettingKey } | undefined;
  return {
    /** Switches the feature off once so many more reads have been answered. */
    turnsOffAfter: (reads: number, key: SettingKey) => void (pending = { after: reads, key }),
    turn: (key: SettingKey, value: boolean) => void (saved = { ...saved, [key]: { version: (saved[key]?.version ?? 1) + 1, value } }),
    breaks: () => void (broken = true),
    look: createSwitchLook(
      {
        readSettings: async () => {
          if (broken) throw new Error('down');
          const answered = saved;
          if (pending !== undefined && --pending.after === 0) saved = { ...saved, [pending.key]: { version: 2, value: false } };
          return answered;
        },
      },
      pino({ level: 'silent' }),
    ),
  };
}

let running: DeliveryRig | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

async function rigWith(settings = savedSettings()) {
  running = await startDeliveryRig(selectiveWriter(), { switchLook: settings.look });
  return { rig: running, settings };
}

const reasonOf = (answer: { statusCode: number; json: () => unknown }) => [answer.statusCode, (answer.json() as { error?: { code?: string; details?: unknown } }).error?.details];
const OFF = [403, { reason: 'ai-off' }];
const SUMMARY_REPLY = JSON.stringify({ sentences: [{ text: 'Widget W-1 is listed.', cites: ['n1'] }] });
const refusals = (rig: DeliveryRig) => rig.events.filter((event) => event.action === 'ai.route_refused').map((event) => event.detail);

describe('every route of an AI feature', () => {
  it('says which feature it belongs to, so the console’s switch holds for it', () => {
    const routes = createEnterpriseExtension().routeGroups.flatMap((group) => group.routes);
    const byFeature = (feature: string) => routes.filter((route) => route.feature === feature).map((route) => `${route.method} ${route.url}`).sort();
    expect({ ask: byFeature('ask'), summary: byFeature('summary'), assistant: byFeature('assistant') }).toMatchSnapshot();
  });
});

describe('a feature the console has off', () => {
  it('refuses each request of it as the deployment’s switch does, records why and reaches no model and no source', async () => {
    const { rig, settings } = await rigWith();
    for (const key of ['features.ask', 'features.summary', 'features.assistant'] as const) settings.turn(key, false);
    const reads = rig.executor.calls.length;
    for (const answer of [await rig.ask('widget W-1'), await rig.summary(), await rig.turn('show widget W-1'), await rig.get(rig.threadUrl)]) expect(reasonOf(answer)).toEqual(OFF);
    expect(rig.stub.bodies).toEqual([]);
    expect(rig.executor.calls.length).toBe(reads);
    expect(refusals(rig)).toEqual(Array.from({ length: 4 }, () => ({ reason: 'ai-off' })));
    expect((await rig.get('/v1/ai/status')).json()).toMatchObject({ ask: { available: false }, summary: { available: false }, assistant: { available: false } });
  });

  it('leaves the other features as they were, and holds nothing over from the refusal once it is on again', async () => {
    const { rig, settings } = await rigWith();
    settings.turn('features.summary', false);
    expect(reasonOf(await rig.summary('switched-key-0000000001'))).toEqual(OFF);
    expect((await rig.get('/v1/ai/status')).json()).toMatchObject({ ask: { available: true }, summary: { available: false }, assistant: { available: true } });
    rig.stub.script('{"intent":"widgetById","inputs":{"id":"W-1"}}');
    expect((await rig.ask('widget W-1')).statusCode).toBe(200);
    settings.turn('features.summary', true);
    const again = await rig.summary('switched-key-0000000001');
    expect([again.statusCode, again.headers['idempotent-replay']]).toEqual([200, undefined]);
  });

  it('gives no stored answer again', async () => {
    const { rig, settings } = await rigWith();
    expect((await rig.summary('stored-key-000000000001')).statusCode).toBe(200);
    settings.turn('features.summary', false);
    expect(reasonOf(await rig.summary('stored-key-000000000001'))).toEqual(OFF);
  });

  it('gives no stored answer where it is switched off between the arrival and the replay, and gives it again once it is on', async () => {
    const { rig, settings } = await rigWith();
    // only a drafted summary is replayed: a failed one is run again
    rig.stub.script(SUMMARY_REPLY);
    expect((await rig.summary('between-key-00000000001')).json()).toMatchObject({ summaryToken: expect.any(String) });
    const replays = () => rig.events.filter((event) => event.action === REPLAY_AUDIT_ACTION).length;
    settings.turnsOffAfter(1, 'features.summary');
    expect(reasonOf(await rig.summary('between-key-00000000001'))).toEqual(OFF);
    expect(replays()).toBe(0);
    settings.turn('features.summary', true);
    const again = await rig.summary('between-key-00000000001');
    expect([again.statusCode, again.headers['idempotent-replay']]).toEqual([200, 'true']);
    expect(replays()).toBe(1);
  });

  it('is refused when what was saved cannot be read, never run', async () => {
    const { rig, settings } = await rigWith();
    settings.breaks();
    expect(reasonOf(await rig.ask('widget W-1'))).toEqual(OFF);
    expect(rig.stub.bodies).toEqual([]);
    expect(refusals(rig)).toEqual([{ reason: 'settings-unavailable' }]);
    expect((await rig.get('/v1/ai/status')).json()).toMatchObject({ ask: { available: false }, summary: { available: false }, assistant: { available: false } });
  });
});

describe('a feature switched off while a request of it runs', () => {
  it.each([
    ['a question', 'features.ask', (rig: DeliveryRig) => rig.ask('widget W-1'), '{"intent":"widgetById","inputs":{"id":"W-1"}}'],
    ['a summary', 'features.summary', (rig: DeliveryRig) => rig.summary('running-key-00000000001'), undefined],
    ['an assistant turn', 'features.assistant', (rig: DeliveryRig) => rig.turn('show widget W-1'), undefined],
  ] as const)('gives no answer, reads and sends nothing more and keeps nothing of %s', async (_name, key, call, reply) => {
    const { rig, settings } = await rigWith();
    if (reply !== undefined) rig.stub.script(reply);
    let readsAtSwitch = 0;
    rig.stub.duringNext(async () => {
      readsAtSwitch = rig.executor.calls.length;
      settings.turn(key, false);
    });
    expect(reasonOf(await call(rig))).toEqual(OFF);
    expect(rig.stub.bodies).toHaveLength(1);
    expect(rig.executor.calls.length).toBe(readsAtSwitch);
    expect(refusals(rig)).toEqual([{ reason: 'ai-off' }]);
    expect(rig.turnsKept()).toBe(0);
  });

  it('drafts no summary in a turn once the summary is off, and refuses the turn', async () => {
    const { rig, settings } = await rigWith();
    rig.stub.script('{"route":"ask","intent":"widgetById","entities":{"id":"W-1"}}', '{"tool":"ai-summary","values":{}}', SUMMARY_REPLY, '{"done":true}');
    rig.stub.duringNext(async () => settings.turn('features.summary', false));
    const answer = await rig.turn('Show W-1 and summarize the view', { viewElementKeys: [JSON.stringify(['node', 'demo', 'widget', 'W-1'])] });
    expect(reasonOf(answer)).toEqual(OFF);
    expect(rig.stub.bodies.join(' ')).not.toContain(SUMMARY_REPLY);
    expect(rig.summaryRuns.flatMap((run) => run.callEnds)).toEqual([]);
    expect(rig.turnsKept()).toBe(0);
  });

  it('holds a turn that brought a drafted summary to the summary’s switch', async () => {
    const { rig, settings } = await rigWith();
    rig.stub.script(SUMMARY_REPLY);
    const { summaryToken } = (await rig.summary()).json() as { summaryToken: string };
    expect(summaryToken).toEqual(expect.any(String));
    rig.stub.duringNext(async () => settings.turn('features.summary', false));
    expect(reasonOf(await rig.turn('show widget W-1', { summaryToken }))).toEqual(OFF);
    expect(rig.turnsKept()).toBe(0);
  });

  it('ends a streamed turn with the refusal and no answer', async () => {
    const { rig, settings } = await rigWith();
    rig.stub.duringNext(async () => settings.turn('features.assistant', false));
    const answer = await rig.turn('show widget W-1', {}, true);
    expect(answer.body).toContain('ai-off');
    expect(answer.body).not.toContain('"event":"answer"');
    expect(rig.turnsKept()).toBe(0);
  });

  it('is refused when what was saved can no longer be read, with no answer and nothing kept', async () => {
    const { rig, settings } = await rigWith();
    rig.stub.duringNext(async () => settings.breaks());
    expect(reasonOf(await rig.summary('unread-key-000000000001'))).toEqual(OFF);
    expect(rig.stub.bodies).toHaveLength(1);
    expect(refusals(rig)).toEqual([{ reason: 'settings-unavailable' }]);
  });

  it('keeps nothing under the replay key, so the same key runs once the feature is on again', async () => {
    const { rig, settings } = await rigWith();
    rig.stub.duringNext(async () => settings.turn('features.summary', false));
    expect(reasonOf(await rig.summary('refused-key-0000000001'))).toEqual(OFF);
    settings.turn('features.summary', true);
    const again = await rig.summary('refused-key-0000000001');
    expect([again.statusCode, again.headers['idempotent-replay']]).toEqual([200, undefined]);
  });
});

describe('a turn of the assistant with the summary off', () => {
  it('is offered no summary and keeps the reading of stored summary notes', async () => {
    const { rig, settings } = await rigWith();
    const toolsOf = () => rig.stub.bodies.join(' ');
    await rig.turn('what is in my notes');
    const before = toolsOf();
    rig.stub.bodies.length = 0;
    settings.turn('features.summary', false);
    await rig.turn('what is in my notes', {});
    expect(toolsOf().includes('ai-notes')).toBe(before.includes('ai-notes'));
    expect(toolsOf()).not.toContain('ai-summary');
  });
});
