import { rmSync } from 'node:fs';
import { aiNotesResponseSchema, assistantChatLookupResponseSchema, copyToNotesResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { ANSWER, ANSWER_TEXT, CANARY, CLASSIFY_ONE, DATA, DONE, PATHS, ROUTE_TO_W1, SUMMARY, answeredTurn, refusedWith, started, summaryToken } from '../testing/ai-delivery-paths.js';
import { DELIVERY_ACTIONS, MODEL_CALL_ACTIONS } from '../testing/ai-delivery-rig.js';
import { exportWebRoot } from '../testing/export-rig.js';

afterAll(() => {
  rmSync(exportWebRoot, { recursive: true, force: true });
  removeAskFolders();
});

describe('each delivery path of the AI routes through the real profile mount, with a writer that rejects only their delivery events', () => {
  it.each(PATHS)('refuses $name with AUDIT_UNAVAILABLE and no data', async ({ prepare, after }) => {
    const harness = await started();
    const call = await prepare(harness);
    harness.writer.rejectOnly(DELIVERY_ACTIONS);
    const answer = await call();
    if (answer.headers['content-type']?.toString().includes('x-ndjson')) {
      expect(answer.body).toContain('AUDIT_UNAVAILABLE');
      expect(answer.body).not.toMatch(/"status":"answered"/);
      for (const text of DATA) expect(answer.body, text).not.toContain(text);
    } else refusedWith(answer);
    expect(harness.writer.refused.length).toBeGreaterThan(0);
    await after?.(harness, answer);
    await harness.rig.stop();
  });

  it('answers the bookkeeping paths with only their classified fields, the lookup with the investigations that have a thread and the clear with `cleared`', async () => {
    const harness = await started();
    await answeredTurn(harness);
    harness.writer.rejectOnly(DELIVERY_ACTIONS);
    const lookup = await harness.rig.post('/v1/assistant/threads/lookup', { investigationIds: [harness.rig.investigationId] });
    expect(lookup.statusCode).toBe(200);
    expect(Object.keys(lookup.json())).toEqual(['withChat']);
    expect(assistantChatLookupResponseSchema.parse(lookup.json())).toEqual({ withChat: [harness.rig.investigationId] });
    for (const text of DATA) expect(lookup.body, text).not.toContain(text);
    const cleared = await harness.rig.post(`${harness.rig.threadUrl}/clear`, {});
    expect(cleared.statusCode).toBe(200);
    expect(Object.keys(cleared.json())).toEqual(['cleared']);
    await harness.rig.stop();
  });

  it('leaves the draft and its version unchanged when the copy is refused: the same token copies at the same version once the writer is healthy', async () => {
    const harness = await started();
    const token = await summaryToken(harness);
    harness.writer.rejectOnly(['ai.case-summary.copy_attempted']);
    refusedWith(await harness.rig.copy(token, 1));
    harness.writer.healthy();
    expect(aiNotesResponseSchema.parse((await harness.rig.get(harness.rig.notesUrl)).json()).entries).toEqual([]);
    const copied = await harness.rig.copy(token, 1);
    expect(copied.statusCode).toBe(200);
    expect(copyToNotesResponseSchema.parse(copied.json())).toMatchObject({ copied: 1, alreadyCopied: false });
    await harness.rig.stop();
  });

  it('sends the provider none of the stored thread text when only the event of that context is rejected, and refuses the turn', async () => {
    const harness = await started();
    await answeredTurn(harness);
    const before = harness.rig.stub.bodies.length;
    harness.writer.rejectOnly(['assistant.thread.context']);
    harness.rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
    refusedWith(await harness.rig.turn('And the second widget?'));
    expect(harness.rig.stub.bodies.slice(before).join('\n')).not.toContain(ANSWER_TEXT);
    await harness.rig.stop();
  });
});

describe('each delivery path with the writer healthy', () => {
  it.each(PATHS)('returns the data of $name', async ({ prepare, healthy }) => {
    const harness = await started();
    const call = await prepare(harness);
    healthy(await call());
    await harness.rig.stop();
  });

  it('returns the lookup and the clear as ever', async () => {
    const harness = await started();
    await answeredTurn(harness);
    expect((await harness.rig.post('/v1/assistant/threads/lookup', { investigationIds: [harness.rig.investigationId] })).json()).toEqual({ withChat: [harness.rig.investigationId] });
    expect((await harness.rig.post(`${harness.rig.threadUrl}/clear`, {})).json()).toEqual({ cleared: true });
    await harness.rig.stop();
  });
});

describe('a writer that rejects only the model-call events', () => {
  it('refuses Ask, the summary and an Assistant turn, and no response holds text of the provider', async () => {
    const harness = await started();
    harness.writer.rejectOnly(MODEL_CALL_ACTIONS);
    const { rig } = harness;
    rig.stub.script(CLASSIFY_ONE);
    refusedWith(await rig.ask('Show widget W-1'));
    rig.stub.script(SUMMARY);
    refusedWith(await rig.summary());
    rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
    const turn = await rig.turn('Which accounts are shown?');
    refusedWith(turn);
    expect(harness.writer.refused.every((action) => MODEL_CALL_ACTIONS.includes(action))).toBe(true);
    await rig.stop();
  });
});
