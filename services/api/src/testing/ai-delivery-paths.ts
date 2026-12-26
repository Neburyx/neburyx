import { aiNotesResponseSchema, assistantChatLookupResponseSchema, assistantThreadListResponseSchema, assistantThreadResponseSchema, copyToNotesResponseSchema, summaryResponseSchema } from '@neburyx/contracts';
import { expect } from 'vitest';
import { startDeliveryRig, selectiveWriter, type DeliveryRig, type SelectiveWriter } from './ai-delivery-rig.js';

export type Response = Awaited<ReturnType<DeliveryRig['get']>>;

export const CANARY = 'CANARY-QUESTION-7';
export const DONE = '{"done":true}';
export const ROUTE_TO_W1 = '{"route":"ask","intent":"widgetById","entities":{"id":"W-1"}}';
export const ANSWER_TEXT = 'Widget W-1 of Ana Silva is listed.';
const SUMMARY_TEXT = 'Two widgets are listed.';
const NOTES_TEXT = '2 widgets are listed.';
export const ANSWER = JSON.stringify({ sentences: [{ text: ANSWER_TEXT, cites: ['r1'] }] });
export const SUMMARY = JSON.stringify({ sentences: [{ text: SUMMARY_TEXT, cites: ['n1', 'n2'] }] });
const CLASSIFY_HEAVY = '{"intent":"sharedGadget","entities":{"id":"W-1"}}';
export const CLASSIFY_ONE = '{"intent":"widgetById","entities":{"id":"W-1"}}';
const HEAVY_MESSAGE = 'Show W-1 and the widgets that share a gadget with it';
export const DATA = [ANSWER_TEXT, SUMMARY_TEXT, NOTES_TEXT, 'Ana Silva', CANARY];

export interface Harness {
  readonly rig: DeliveryRig;
  readonly writer: SelectiveWriter;
  /** The sentence the model answers with, when the harness rewrites the scripted one. */
  readonly answerText?: string;
}

export async function started(maxSteps?: number): Promise<Harness> {
  const writer = selectiveWriter();
  return { rig: await startDeliveryRig(writer, maxSteps === undefined ? {} : { maxSteps }), writer };
}

export const refusedWith = (answer: Response): void => {
  expect(answer.statusCode).toBe(503);
  expect(answer.json().error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  for (const text of DATA) expect(answer.body, text).not.toContain(text);
};

/** A turn answered and stored in the thread, while the writer is healthy. */
export async function answeredTurn({ rig }: Harness, message = `Which accounts are shown ${CANARY}`): Promise<void> {
  rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
  const answer = await rig.turn(message);
  expect(answer.statusCode).toBe(200);
  await rig.threadWritten(1);
}

/** A summary drafted while the writer is healthy: its token. */
export async function summaryToken({ rig }: Harness): Promise<string> {
  rig.stub.script(SUMMARY);
  const body = summaryResponseSchema.parse((await rig.summary()).json());
  if (body.status !== 'ok') throw new Error('the summary was not drafted');
  return body.summaryToken;
}

export interface Path {
  readonly name: string;
  /** The delivery events the path writes; a held acknowledgement of the first one to arrive stops the delivery. */
  readonly actions: readonly string[];
  /** Makes what the path needs while the writer is healthy. */
  readonly prepare: (harness: Harness) => Promise<() => Promise<Response>>;
  readonly healthy: (answer: Response) => void;
  /** What a refused call leaves, read after the writer is healthy again. */
  readonly after?: (harness: Harness, answer: Response) => Promise<void>;
}

const heavyContinue = async ({ rig }: Harness): Promise<{ readonly token: string }> => {
  rig.stub.script(CLASSIFY_HEAVY);
  const stopped = (await rig.ask('Which widgets share a gadget with W-1?')).json();
  const token: unknown = stopped.answered?.continueToken;
  if (typeof token !== 'string') throw new Error('no continue token');
  return { token };
};

export const PATHS: readonly Path[] = [
  {
    name: '1 thread history',
    actions: ['assistant.thread.read'],
    prepare: async (harness) => {
      await answeredTurn(harness);
      return () => harness.rig.get(harness.rig.threadUrl);
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(assistantThreadResponseSchema.parse(answer.json()).turns).toHaveLength(1);
      expect(answer.body).toContain(CANARY);
    },
  },
  {
    name: '2 thread list',
    actions: ['assistant.thread.listed'],
    prepare: async (harness) => {
      await answeredTurn(harness);
      return () => harness.rig.get('/v1/assistant/threads');
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(assistantThreadListResponseSchema.parse(answer.json()).items).toHaveLength(1);
      expect(answer.body).toContain(CANARY);
    },
  },
  {
    name: '5 assistant turn, JSON',
    actions: ['assistant.turn.step', 'assistant.turn.closed', 'assistant.ask'],
    prepare: async (harness) => {
      harness.rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
      return () => harness.rig.turn('Which accounts are shown?');
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toMatchObject({ status: 'answered', route: 'ask' });
      expect(answer.body).toContain(ANSWER_TEXT);
    },
  },
  {
    name: '5 assistant turn, NDJSON',
    actions: ['assistant.turn.part', 'assistant.turn.step', 'assistant.turn.closed', 'assistant.ask'],
    prepare: async (harness) => {
      harness.rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
      return () => harness.rig.turn('Which accounts are shown?', {}, true);
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(answer.body).toContain(ANSWER_TEXT);
      expect(answer.body).not.toContain('AUDIT_UNAVAILABLE');
    },
  },
  {
    name: '6 confirmation resume',
    actions: ['assistant.turn.step', 'assistant.turn.closed', 'assistant.ask'],
    prepare: async (harness) => {
      harness.rig.stub.script(ROUTE_TO_W1, '{"tool":"sharedGadget","values":{"id":"W-1"}}', DONE, ANSWER);
      const waiting = (await harness.rig.turn(HEAVY_MESSAGE)).json();
      if (waiting.status !== 'confirmation') throw new Error(`not waiting: ${JSON.stringify(waiting).slice(0, 200)}`);
      return () => harness.rig.turn(HEAVY_MESSAGE, { confirmation: { pendingId: waiting.pendingId, plan: waiting.plan, decision: 'confirm' } });
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toMatchObject({ status: 'answered' });
    },
  },
  {
    name: '7 stored answer text as agent context',
    actions: ['assistant.thread.context'],
    prepare: async (harness) => {
      await answeredTurn(harness);
      const before = harness.rig.stub.bodies.length;
      harness.rig.stub.script(ROUTE_TO_W1, DONE, ANSWER);
      return async () => {
        const answer = await harness.rig.turn('And the second widget?');
        const seen = harness.rig.stub.bodies.slice(before).join('\n');
        const text = harness.answerText ?? ANSWER_TEXT;
        if (answer.statusCode === 200) expect(seen).toContain(text);
        else expect(seen).not.toContain(text);
        return answer;
      };
    },
    healthy: (answer) => expect(answer.statusCode).toBe(200),
  },
  {
    name: '8 ask',
    actions: ['ask.question'],
    prepare: async (harness) => {
      harness.rig.stub.script(CLASSIFY_ONE);
      return () => harness.rig.ask('Show widget W-1');
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toMatchObject({ answered: { intent: 'widgetById', outcome: 'complete' } });
    },
  },
  {
    name: '8 ask continue',
    actions: ['ask.continue'],
    prepare: async (harness) => {
      const { token } = await heavyContinue(harness);
      return () => harness.rig.post('/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGadget', entities: { id: 'W-1' }, continueToken: token });
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toMatchObject({ answered: { intent: 'sharedGadget', outcome: 'complete' } });
    },
  },
  {
    name: '9 AI notes read',
    actions: ['ai.notes.read'],
    prepare: async (harness) => {
      const token = await summaryToken(harness);
      expect((await harness.rig.copy(token, 1)).statusCode).toBe(200);
      return () => harness.rig.get(harness.rig.notesUrl);
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(aiNotesResponseSchema.parse(answer.json()).entries).toHaveLength(1);
      expect(answer.body).toContain(NOTES_TEXT);
    },
  },
  {
    name: '10 AI notes copy',
    actions: ['ai.case-summary.copy_attempted'],
    prepare: async (harness) => {
      const token = await summaryToken(harness);
      return () => harness.rig.copy(token, 1);
    },
    healthy: (answer) => {
      expect(answer.statusCode).toBe(200);
      expect(copyToNotesResponseSchema.parse(answer.json())).toMatchObject({ copied: 1, alreadyCopied: false });
    },
    after: async ({ rig, writer }) => {
      writer.healthy();
      const notes = aiNotesResponseSchema.parse((await rig.get(rig.notesUrl)).json());
      expect(notes.entries).toEqual([]);
    },
  },
];

/** An answer that names nobody: under the mask a sentence that repeats a name is not supported by what was read, and the turn would answer nothing. */
const UNNAMED = JSON.stringify({ sentences: [{ text: 'Widget W-1 is listed.', cites: ['r1'] }] });
export const UNNAMED_REPLIES: Readonly<Record<string, readonly string[]>> = { '5 assistant turn, JSON': [ROUTE_TO_W1, DONE, UNNAMED], '5 assistant turn, NDJSON': [ROUTE_TO_W1, DONE, UNNAMED], '6 confirmation resume': [DONE, UNNAMED] };
