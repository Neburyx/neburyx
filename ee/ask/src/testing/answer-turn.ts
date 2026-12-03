import { AIMessage, fakeModel } from '@neburyx/ee-assistant-agent/testing';
import type { ExtensionRequest } from '@neburyx/contracts';
import { VIEW_BODY, answerOf, ok, rig, type Rig, type RigOptions } from './assistant-rig.js';

export interface ToolCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export interface AnswerTurnOptions {
  /** The reads the model makes before it answers. */
  readonly steps?: readonly ToolCall[];
  /** The blocks of each answer the model gives, in order. */
  readonly answers: readonly (readonly unknown[])[];
  readonly route?: string;
  readonly rig?: Omit<RigOptions, 'agent' | 'reply'>;
  readonly body?: unknown;
  readonly request?: Partial<ExtensionRequest>;
}

/** Runs one Assistant turn whose model reads, answers as scripted, and then ends; returns what the person got and what the model was told after each of its calls. */
export async function answerTurn(options: AnswerTurnOptions) {
  const model = fakeModel();
  for (const step of options.steps ?? [{ name: 'view', args: {} }]) model.respondWithTools([step]);
  for (const blocks of options.answers) model.respondWithTools([{ name: 'answer', args: { blocks } }]);
  model.respond(new AIMessage('Done.'));
  const r: Rig = await rig({ ...options.rig, reply: ok(options.route ?? '{"route":"view"}'), agent: { model, maxInputTokens: 200_000 } });
  const given = await answerOf(r.route.handler(r.request(options.body ?? VIEW_BODY, options.request)));
  const toolResults = model.calls.flatMap((call) => call.messages.filter((message) => message.type === 'tool').map((message) => String(message.content)));
  return { given, r, model, checked: [...new Set(toolResults)].filter((content) => content.startsWith('Checked:')) };
}
