import { AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import { fakeModel } from '@langchain/core/testing';
import type { AuditEvent } from '@neburyx/contracts';
import { createProductAuditAdapter, type AuditedCallContext } from '@neburyx/ee-ai-runtime';
import { AUDITED_PROFILE_KEY, DEFAULT_TOOL_NAMES } from '@neburyx-kit/agent-kit';
import { auditChatModel } from '@neburyx-kit/llm-runtime';
import { createDeepAgent } from 'deepagents';
import { tool } from 'langchain';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AUDITED_MODEL_NAME, libraryHookOf, registerProfiles } from './chat-port.js';

const context: AuditedCallContext = { action: 'assistant.agent', actorId: 'person-1', actorRole: 'investigator', traceId: 'trace-1' };

function hookOf(modelRef: string) {
  const events: AuditEvent[] = [];
  const adapter = createProductAuditAdapter({ sink: { record: async (event) => void events.push(event) } });
  return { events, hook: libraryHookOf({ audit: adapter, hook: { context: () => context, promptId: 'assistant.agent', promptVersion: 1, modelRef } }) };
}

interface Seen {
  readonly bound: string[][];
  readonly sent: string[];
}

/** A scripted model that notes the tools it is bound to and, for every call, the whole messages it is sent (type, content and extra fields). */
function recordingModel(): { readonly model: ReturnType<typeof fakeModel>; readonly seen: Seen } {
  const seen: Seen = { bound: [], sent: [] };
  const model = fakeModel().respondWithTools([{ name: 'read_view', args: {} }]).respondWithTools([{ name: 'answer', args: { text: 'x' } }]).respond(new AIMessage('Done.'));
  const original = model.bindTools.bind(model);
  model.bindTools = ((tools: Parameters<typeof original>[0]) => {
    seen.bound.push(tools.map((entry) => ('name' in entry ? String(entry.name) : '')).sort());
    const bound = original(tools);
    const invoke = bound.invoke.bind(bound);
    bound.invoke = ((messages: BaseMessage[], options?: never) => {
      seen.sent.push(JSON.stringify(messages.map((message) => ({ type: message.type, content: message.content, extra: message.additional_kwargs }))));
      return invoke(messages, options);
    }) as typeof bound.invoke;
    return bound;
  }) as typeof model.bindTools;
  return { model, seen };
}

const readView = tool(() => 'read', { name: 'read_view', description: 'Reads the view.', schema: z.object({}) });
const answer = tool(() => 'checked', { name: 'answer', description: 'Gives the answer.', schema: z.object({ text: z.string() }) });

/** A two-call loop through deepagents on the audited model, with the profile or, when `profileless`, with the identifier taken away. */
async function loop(profileless: boolean, modelRef = 'claude-sonnet-5-5') {
  registerProfiles();
  const { model, seen } = recordingModel();
  const { events, hook } = hookOf(modelRef);
  const wrapped = auditChatModel(model, hook);
  if (profileless) Object.defineProperty(wrapped, 'model_name', { value: undefined });
  await createDeepAgent({ model: wrapped, tools: [readView, answer], systemPrompt: 'rules' }).invoke({ messages: [new HumanMessage('question')] });
  return { seen, events };
}

describe('the harness profile and the audited model name of the library, as one pair', () => {
  it('names the audited model by the identifier the profile is registered under: one colon, the prefix audited, whatever model is configured', () => {
    expect(AUDITED_MODEL_NAME.split(':')[0]).toBe(AUDITED_PROFILE_KEY);
    for (const modelRef of ['claude-sonnet-5-5', 'llama3:8b', 'a:b:c']) {
      const model = auditChatModel(fakeModel(), hookOf(modelRef).hook) as unknown as { model_name: string; getName(): string };
      expect(model.model_name).toBe(AUDITED_MODEL_NAME);
      expect(model.model_name.split(':')).toHaveLength(2);
      expect(['ChatAnthropic', 'ChatOpenAI', 'ChatGoogleGenerativeAI']).not.toContain(model.getName());
    }
  });

  it('has deepagents remove its own tools from every request, so the model is bound only to the product\'s tools; a model with no identifier is sent them (the control)', async () => {
    const without = await loop(true);
    expect(without.seen.bound.flat()).toContain('read_file');
    const withProfile = await loop(false);
    expect(withProfile.seen.bound.length).toBeGreaterThan(1);
    for (const names of withProfile.seen.bound) {
      for (const name of DEFAULT_TOOL_NAMES) expect(names).not.toContain(name);
      expect(names.every((name) => name === 'answer' || name === 'read_view')).toBe(true);
    }
  });

  it('changes nothing but the tools: every call sends the same whole messages with the profile and without it', async () => {
    const without = await loop(true);
    const withProfile = await loop(false);
    expect(withProfile.seen.sent.length).toBeGreaterThan(1);
    expect(withProfile.seen.sent).toEqual(without.seen.sent);
    expect(withProfile.seen.bound).not.toEqual(without.seen.bound);
  });

  it('audits every call of the bound model, one product event each, and the bound model still reports the audited name', async () => {
    const { seen, events } = await loop(false);
    expect(events).toHaveLength(seen.sent.length);
    expect(events.every((event) => event.result === 'success' && event.action === 'assistant.agent')).toBe(true);
    const { hook } = hookOf('claude-sonnet-5-5');
    const bound = auditChatModel(fakeModel(), hook).bindTools?.([readView]) as unknown as { model_name: string };
    expect(bound.model_name).toBe(AUDITED_MODEL_NAME);
  });
});
