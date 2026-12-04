import http from 'node:http';
import https from 'node:https';
import { gunzipSync } from 'node:zlib';
import { AIMessage, awaitAllCallbacks, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { resetTracingGuardForTest } from '@neburyx/ee-ai-runtime';
import { applyTracingSetting } from '@neburyx/ee-assistant-agent';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { VIEW_BODY, answerOf, ok, rig } from './assistant-rig.js';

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

