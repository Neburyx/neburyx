import http from 'node:http';
import https from 'node:https';
import { gunzipSync } from 'node:zlib';
import { AIMessage, awaitAllCallbacks, fakeModel, runNoTracingEgressTurn, type EgressRecord } from '@neburyx-kit/agent-kit/testing';
import { resetTracingGuardForTest } from '@neburyx/ee-ai-runtime';
import { TRACING_OPT_IN_VARIABLE, applyTracingSetting, readTracingOptIn } from '@neburyx/ee-assistant-agent';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { BODY, V, VIEW_BODY, answerOf, nodeOf, ok, okResult, rig, routeAsk } from './assistant-rig.js';
import { egressSpy } from './egress-spy.js';

const VIEW = ok('{"route":"view"}');
const ENDPOINT = 'https://tracing.example.test';
export const OPERATOR: Readonly<Record<string, string>> = { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'ls-test-key', LANGSMITH_ENDPOINT: ENDPOINT, LANGCHAIN_TRACING_V2: 'true', LANGCHAIN_API_KEY: 'lc-test-key', LANGCHAIN_ENDPOINT: 'https://api.smith.langchain.com' };

export interface Sent {
  readonly host: string;
  readonly body: string;
}

export const sent: Sent[] = [];

const textOf = async (body: unknown): Promise<string> => {
  if (typeof body === 'string') return body;
  if (body instanceof Blob) return body.text();
  if (body instanceof FormData) return (await Promise.all([...body.values()].map((part) => (typeof part === 'string' ? part : part.text())))).join('\n');
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
  if (body instanceof ReadableStream) {
    const bytes = Buffer.from(await new Response(body).arrayBuffer());
    return (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString('utf8');
  }
  return '';
};

const hostOf = (input: unknown): string => {
  if (typeof input === 'string' || input instanceof URL) return new URL(input).host;
  return input instanceof Request ? new URL(input.url).host : '';
};

/** Records every request an HTTP client of the stack makes and answers none of them for real. */
export function recordRequests(): void {
  beforeEach(() => {
  sent.length = 0;
  resetTracingGuardForTest();
  vi.stubGlobal('fetch', async (input: unknown, init?: { body?: unknown }) => {
    sent.push({ host: hostOf(input), body: await textOf(init?.body ?? (input instanceof Request ? await input.clone().text() : undefined)) });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  });
  // the other doors an HTTP client could use: record the host and refuse
  for (const module of [http, https]) {
    vi.spyOn(module, 'request').mockImplementation((...args: unknown[]) => {
      sent.push({ host: String(args[0] instanceof URL || typeof args[0] === 'string' ? args[0] : 'unknown'), body: '' });
      throw new Error('no network in this test');
    });
  }
});

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetTracingGuardForTest();
  });
}

/** Sets the variables as an operator's environment would hold them (before the setting is applied at start, or after it), then runs a real turn through the route on a scripted model. */
export async function turnWith(variables: Readonly<Record<string, string>>, optIn: boolean, when: 'before' | 'after' = 'before'): Promise<void> {
  if (when === 'before') Object.assign(process.env, variables);
  applyTracingSetting(optIn);
  if (when === 'after') Object.assign(process.env, variables);
  const model = fakeModel()
    .respondWithTools([{ name: 'view', args: {} }])
    .respond(new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is in view.', cites: ['n1'] }] }] }, id: 'call-answer' }] }));
  const r = await rig({ reply: VIEW, agent: { model } });
  expect(await answerOf(r.route.handler(r.request(VIEW_BODY)))).toMatchObject({ status: 'answered' });
  await awaitAllCallbacks();
}


/** The synthetic payloads of an egress turn: the question and the agent instructions the rig already holds, the input of the read and the text of the answer. Each is a distinct string. */
export const MARKERS = { question: 'SENTINEL-MESSAGE', instructions: 'SENTINEL-AGENT-PROMPT', toolInput: 'SENTINEL-TOOL-INPUT', answer: 'SENTINEL-ANSWER' } as const;

/** Every variable of the tracing and logging families an operator's environment could hold, with synthetic values. */
export const EGRESS_VARIABLES: Readonly<Record<string, string>> = { ...OPERATOR, LANGCHAIN_VERBOSE: 'true' };

export interface EgressTurn {
  /** What the turn answered. */
  readonly answer: Awaited<ReturnType<typeof answerOf>>;
  /** The requests attempted and the lines logged during the turn. */
  readonly record: EgressRecord<unknown>;
  /** The text the model was given, the input the read was asked with, and the number of reads that ran. */
  readonly handled: { readonly modelSaw: string; readonly asked: string; readonly reads: number };
}

export interface EgressTurnOptions {
  readonly variables: Readonly<Record<string, string>>;
  /** The value of the host's switch `NEBURYX_ASSISTANT_TRACING` for the run; absent, the switch is unset. */
  readonly switchValue?: string;
  readonly when?: 'before' | 'after';
  /** The host applies its setting the way it does at start. Default true; a control that bypasses the product's guard leaves it out. */
  readonly applyHostSetting?: boolean;
  /** Keeps the library helper's canned `fetch` reply, so that a turn that traces can finish. Default: a `fetch` that records the attempt and rejects. */
  readonly cannedFetch?: boolean;
  readonly libraryClear?: 'real' | 'bypass';
  readonly productClear?: 'real' | 'bypass';
  /** Runs immediately before the library's clear of the tracing variables, each time it runs. */
  readonly beforeLibraryClear?: () => void;
  /** Replaces the full turn, for the self-check of the recorder. */
  readonly turn?: () => Promise<unknown>;
}

/** The answer's marker is the identifier of an element the read returns: a sentence may only name what the read holds, so any other text of the marker's kind would be removed by the checks. */
const ANSWER_SENTENCE = `${V.title} ${MARKERS.answer} and ${V.title.toLowerCase()} A-2 are listed.`;

const markedResult = (): ReturnType<typeof okResult> => {
  // the stand-in read is parsed by the schema, so the narrowing and the cast back below only swap one node
  const base = okResult();
  const read = base.result as { status: string; nodes?: unknown[] };
  if (read.status !== 'ok' || read.nodes === undefined) throw new Error('the stand-in read is not ok');
  return { ...base, result: { ...read, nodes: [nodeOf(MARKERS.answer), ...read.nodes.slice(1)] } } as ReturnType<typeof okResult>;
};

/**
 * Runs one full Assistant turn through the route, the adapters and the library loop (a read of the product with the tool input marker, then the checked `answer` tool with the answer marker) inside the library's egress recorder.
 * This helper owns the setup and the cleanup of both guards: the product's guard is reset before the run and after the library has restored its own state and the variables, and the host's switch is saved and put back.
 */
export async function runEgressTurn(options: EgressTurnOptions): Promise<EgressTurn> {
  const savedSwitch = process.env[TRACING_OPT_IN_VARIABLE];
  const seen: string[] = [];
  let handled: EgressTurn['handled'] | undefined;
  let answered: EgressTurn['answer'] | undefined;
  resetTracingGuardForTest();
  egressSpy.before = options.beforeLibraryClear;
  egressSpy.library = options.libraryClear ?? 'real';
  egressSpy.product = options.productClear ?? 'real';
  try {
    const record = await runNoTracingEgressTurn({
      variables: options.variables,
      when: options.when ?? 'before',
      apply: () => {
        if (options.switchValue === undefined) delete process.env[TRACING_OPT_IN_VARIABLE];
        else process.env[TRACING_OPT_IN_VARIABLE] = options.switchValue;
        if (options.applyHostSetting !== false) {
          const optIn = readTracingOptIn(process.env);
          if (!optIn.ok) throw new Error(optIn.problem);
          applyTracingSetting(optIn.optIn);
        }
        if (options.cannedFetch !== true) {
          const recording = globalThis.fetch;
          globalThis.fetch = (...args: Parameters<typeof fetch>) => {
            void recording(...args);
            return Promise.reject(new Error('no network in this test'));
          };
        }
      },
      turn: async () => {
        try {
          if (options.turn !== undefined) return await options.turn();
          const call = (reply: () => AIMessage) => (messages: readonly { readonly content: unknown }[]): AIMessage => {
            seen.push(JSON.stringify(messages.map((message) => message.content)));
            return reply();
          };
          // the scripted replies take a function of the messages, which the library's fake model types narrowly: `as never` passes it through
          const model = fakeModel()
            .respond(call(() => new AIMessage({ content: '', tool_calls: [{ name: 'shared', args: { id: MARKERS.toolInput }, id: 'call-read', type: 'tool_call' }] })) as never)
            .respond(call(() => new AIMessage({ content: '', tool_calls: [{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: ANSWER_SENTENCE, cites: ['r1', 'r2'] }] }] }, id: 'call-answer', type: 'tool_call' }] })) as never)
            .respond(new AIMessage('Done.'));
          const r = await rig({ reply: routeAsk('shared', { id: MARKERS.toolInput }), agent: { model }, run: () => ({ status: 'ok' as const, result: markedResult() }) });
          answered = await answerOf(r.route.handler(r.request(BODY)));
          handled = { modelSaw: seen.join('\n'), asked: JSON.stringify(r.runs.map((run) => run.asked)), reads: r.runs.length };
          return answered;
        } finally {
          await awaitAllCallbacks();
        }
      },
    });
    if (options.turn !== undefined) return { answer: undefined as never, record, handled: { modelSaw: '', asked: '', reads: 0 } };
    if (answered === undefined || handled === undefined) throw new Error('the turn did not finish');
    return { answer: answered, record, handled };
  } finally {
    if (savedSwitch === undefined) delete process.env[TRACING_OPT_IN_VARIABLE];
    else process.env[TRACING_OPT_IN_VARIABLE] = savedSwitch;
    egressSpy.before = undefined;
    egressSpy.library = 'real';
    egressSpy.product = 'real';
    resetTracingGuardForTest();
  }
}

/** Fails when the turn attempted any request. */
export function assertNoRequests(record: EgressRecord<unknown>): void {
  expect(record.requests, 'requests attempted during the turn').toEqual([]);
}

/** Fails when a logged line holds any of the markers. */
export function assertNoPayloadLogged(record: EgressRecord<unknown>): void {
  for (const [name, marker] of Object.entries(MARKERS)) {
    expect(record.logged.filter((line) => line.includes(marker)), `lines logged with the ${name} marker`).toEqual([]);
  }
}

/** The turn answered through the read and the checked `answer` tool, and each marker is in what the turn handled, so that a silent record cannot come from a turn that never carried a payload. */
export function assertTurnCarriedPayloads(turn: EgressTurn): void {
  expect(turn.answer).toMatchObject({ status: 'answered' });
  expect(turn.handled.reads).toBe(1);
  expect(turn.handled.asked).toContain(MARKERS.toolInput);
  expect(turn.handled.modelSaw).toContain(MARKERS.question);
  expect(turn.handled.modelSaw).toContain(MARKERS.instructions);
  expect(JSON.stringify(turn.answer)).toContain(MARKERS.answer);
}
