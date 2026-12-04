import type { RecordQueue } from '@neburyx/contracts';
import { fakeModel, AIMessage } from '@neburyx-kit/agent-kit/testing';
import type { CheckRunner } from '@neburyx-kit/grounded-answers';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, ok, rig } from '../testing/assistant-rig.js';
import { createMemoryAssistantThreadStore } from './thread-store.js';
import { noteCheckRefused, withTurnAudit } from './turn-audit.js';

afterAll(removeAskFolders);

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const TURN = '0192f000-0000-7000-8000-0000000000b1';
const QUESTION = 'Which zebra-marker account is the largest?';
const SENTENCE = `${V.title} A-1 is in view.`;
const CAUSES = ['worker-failed', 'timeout', 'cancelled'] as const;
const records: RecordQueue = { enqueue: (job) => void job.write().catch(() => undefined) };
const body = { ...VIEW_BODY, investigationId: INVESTIGATION, message: QUESTION, turnId: TURN };
const refusing = (reason: (typeof CAUSES)[number]): CheckRunner => ({ run: () => Promise.resolve({ status: 'refused', reason }) });

describe('the log line of an assistant check that could not run', () => {
  describe.each(CAUSES)('cause %s', (reason) => {
    it('is written once on the view route, with the cause, the route and the turn, and no text', async () => {
      const logs: { fields: Record<string, unknown>; message: string }[] = [];
      const t = await rig({ reply: ok('{"route":"view"}'), view: ok(JSON.stringify({ sentences: [{ text: SENTENCE, cites: ['n1'] }] })), checks: refusing(reason), logs, threadStore: createMemoryAssistantThreadStore(), records });
      await answerOf(t.route.handler(t.request(body, { principalId: PERSON }))).catch(() => undefined);
      const lines = logs.filter((line) => line.fields['event'] === 'assistant.check_refused');
      expect(lines).toHaveLength(1);
      expect(lines[0]?.fields).toEqual({ event: 'assistant.check_refused', reason, route: 'view', turnId: TURN });
      const serialized = JSON.stringify(logs);
      expect(serialized).not.toContain('zebra-marker');
      expect(serialized).not.toContain(SENTENCE);
    });

    it('is written once on the tool path, with the cause, the route and the turn, and no text', async () => {
      const logs: { fields: Record<string, unknown>; message: string }[] = [];
      const model = fakeModel()
        .respondWithTools([{ name: 'view', args: {} }])
        .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: SENTENCE, cites: ['n1'] }] }] } }])
        .respond(new AIMessage('Done.'));
      const t = await rig({ reply: ok('{"route":"view"}'), checks: refusing(reason), agent: { model, maxCalls: 8 }, logs, threadStore: createMemoryAssistantThreadStore(), records });
      await answerOf(t.route.handler(t.request(body, { principalId: PERSON }))).catch(() => undefined);
      const lines = logs.filter((line) => line.fields['event'] === 'assistant.check_refused');
      expect(lines).toHaveLength(1);
      expect(lines[0]?.fields).toEqual({ event: 'assistant.check_refused', reason, route: 'tool', turnId: TURN });
      const serialized = JSON.stringify(logs);
      expect(serialized).not.toContain('zebra-marker');
      expect(serialized).not.toContain(SENTENCE);
    });
  });

  it('is not written when the checks judged, on either route', async () => {
    const answer = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: SENTENCE, cites: ['n1'] }] }] } };
    const viewLogs: { fields: Record<string, unknown>; message: string }[] = [];
    const onView = await rig({ reply: ok('{"route":"view"}'), view: ok(JSON.stringify({ sentences: [{ text: SENTENCE, cites: ['n1'] }] })), logs: viewLogs });
    await answerOf(onView.route.handler(onView.request(VIEW_BODY)));
    const toolLogs: { fields: Record<string, unknown>; message: string }[] = [];
    const model = fakeModel().respondWithTools([{ name: 'view', args: {} }]).respondWithTools([answer]).respond(new AIMessage('Done.'));
    const onTool = await rig({ reply: ok('{"route":"view"}'), agent: { model, maxCalls: 8 }, logs: toolLogs });
    await answerOf(onTool.route.handler(onTool.request(VIEW_BODY)));
    expect([...viewLogs, ...toolLogs].filter((line) => line.fields['event'] === 'assistant.check_refused')).toHaveLength(0);
  });

  it('leaves the turn id out when the turn has no thread', async () => {
    const logs: { fields: Record<string, unknown>; message: string }[] = [];
    const t = await rig({ reply: ok('{"route":"view"}'), view: ok(JSON.stringify({ sentences: [{ text: SENTENCE, cites: ['n1'] }] })), checks: refusing('worker-failed'), logs });
    await answerOf(t.route.handler(t.request(VIEW_BODY))).catch(() => undefined);
    expect(logs.filter((line) => line.fields['event'] === 'assistant.check_refused').map((line) => line.fields)).toEqual([{ event: 'assistant.check_refused', reason: 'worker-failed', route: 'view' }]);
  });

  it('is written once a turn, however many checks of the turn are refused', async () => {
    const logs: { fields: Record<string, unknown>; message: string }[] = [];
    const handler = withTurnAudit({ logger: () => ({ warn: (fields: Record<string, unknown>, message: string) => void logs.push({ fields, message }) }), audit: () => undefined } as never, () => {
      noteCheckRefused('cancelled', 'tool');
      noteCheckRefused('cancelled', 'tool');
      return Promise.resolve({ status: 'not-answered', route: 'view', sentence: 'placeholder' } as never);
    });
    await handler({ traceId: 't', principalId: PERSON, principalRole: 'investigator', signal: new AbortController().signal } as never);
    expect(logs.filter((line) => line.fields['event'] === 'assistant.check_refused')).toHaveLength(1);
  });
});
