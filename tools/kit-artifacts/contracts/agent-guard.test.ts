import { randomUUID } from 'node:crypto';
import { runAgent, type AgentControl, type AgentRun } from '@neburyx-kit/agent-kit';
import { AIMessage, KNOWN_REMOVED_FRAMEWORK_TOOLS, fakeModel, toolListFailures, type ToolListCheck } from '@neburyx-kit/agent-kit/testing';
import type { AuditSink } from '@neburyx-kit/contracts';
import { auditChatModel, createCallRecorder } from '@neburyx-kit/llm-runtime';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

/** The tools of the synthetic host, written here and not taken from any package: the whole allowlist. */
const ALLOWED = ['answer', 'read_items'];

const OFFERS = [
  { name: 'read_items', description: 'Reads the synthetic items.', schema: z.object({}) },
  { name: 'answer', description: 'Gives the checked answer.', schema: z.object({ text: z.string() }) },
];

const sink: AuditSink = { record: () => Promise.resolve() } as unknown as AuditSink;

interface Turn {
  readonly run: AgentRun;
  readonly sent: string[][];
}

/** A scripted turn through the installed `runAgent`: an ordinary call that reads, then the last call that answers. The model is recorded where it is bound to its tools, and wrapped as the product's chat model is. */
async function turn(options: { readonly audited: boolean }): Promise<Turn> {
  const sent: string[][] = [];
  const inner = fakeModel().respondWithTools([{ name: 'read_items', args: {} }]).respondWithTools([{ name: 'answer', args: { text: 'synthetic answer' } }]).respond(new AIMessage('Done.'));
  const bind = inner.bindTools.bind(inner);
  inner.bindTools = ((tools: Parameters<typeof bind>[0]) => {
    sent.push(tools.map((entry) => ('name' in entry ? String(entry.name) : '')).sort());
    return bind(tools);
  }) as typeof inner.bindTools;
  const model = options.audited
    ? auditChatModel(inner, {
        recorder: createCallRecorder({ sink, now: () => '2026-01-01T00:00:00.000Z', newEventId: () => randomUUID() }),
        context: () => ({ action: 'kit-contracts.guard', actorId: 'synthetic-actor', traceId: randomUUID() }),
        promptId: 'synthetic-prompt',
        promptVersion: 1,
        modelRef: 'synthetic-model',
      })
    : inner;
  const control: AgentControl = { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false };
  const run = await runAgent({
    model,
    system: 'Synthetic rules.',
    user: 'Synthetic question.',
    tools: OFFERS,
    dispatch: (request, shared) => {
      if (request.name === 'answer') {
        shared.answered = true;
        shared.stop = true;
      }
      return Promise.resolve('Checked.');
    },
    control,
    maxCalls: 2,
    finalTool: 'answer',
    signal: new AbortController().signal,
  });
  return { run, sent };
}

/** The list of one request; a turn that made fewer requests than the test reads fails here by name. */
const requestOf = (lists: readonly (readonly string[])[], index: number): readonly string[] => {
  const list = lists[index];
  if (list === undefined) throw new Error(`the turn made no request ${index + 1}`);
  return list;
};

const check = (given: Turn, change: Partial<ToolListCheck> = {}): string[] =>
  toolListFailures({ allowed: ALLOWED, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: given.run.assembled, sent: given.sent, requireAllOnFirst: true, lastCallOnly: 'answer', ...change });

describe('a scripted turn through the installed agent loop, over an audited model', () => {
  it('offers the allowlist and the final tool alone on the last call, and the captures are not empty', async () => {
    const given = await turn({ audited: true });
    expect(given.run.assembled.length).toBeGreaterThan(0);
    expect(given.sent.length).toBe(2);
    expect(check(given)).toEqual([]);
    expect(given.sent.at(-1)).toEqual(['answer']);
  });

  it('names each failure when the lists are changed', async () => {
    const given = await turn({ audited: true });
    const assembled = given.run.assembled;
    const [firstSent, lastSent] = [requestOf(given.sent, 0), requestOf(given.sent, 1)];
    expect(check(given, { assembled: [[...requestOf(assembled, 0), 'delete'], ...assembled.slice(1)] })).toEqual([expect.stringContaining('"delete"')]);
    expect(check(given, { sent: [[...firstSent, 'delete'], lastSent] })).toEqual([expect.stringContaining('"delete"')]);
    expect(check(given, { sent: [firstSent.filter((name) => name !== 'read_items'), lastSent] })).toEqual([expect.stringContaining('"read_items"')]);
    expect(check(given, { sent: [firstSent, ['answer', 'read_items']] })).toEqual([expect.stringContaining('"read_items"')]);
  });

  it('accepts a known removed framework tool in the assembled list and refuses it in the sent list', async () => {
    const given = await turn({ audited: true });
    const known = KNOWN_REMOVED_FRAMEWORK_TOOLS[0] ?? '';
    expect(known).not.toBe('');
    expect(check(given, { assembled: [[...requestOf(given.run.assembled, 0), known]] })).toEqual([]);
    expect(check(given, { sent: [[...requestOf(given.sent, 0), known], requestOf(given.sent, 1)] })).toEqual([expect.stringContaining(`"${known}"`)]);
  });

  it('exposes the framework\'s own tools at the assembled capture for a model that no profile matches', async () => {
    const given = await turn({ audited: false });
    const failures = check(given);
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.join('\n')).toContain('framework');
  });
});
