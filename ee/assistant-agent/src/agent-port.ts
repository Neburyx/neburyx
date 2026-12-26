import './tracing-guard-load.js';
import { applyTracingSetting as mirrorTracingSetting, runAgent as runLibraryAgent, type AgentControl, type AgentRun, type AgentRunOptions as LibraryRunOptions, type ToolRequest } from '@neburyx-kit/agent-kit';
import type { ZodObject, ZodRawShape } from 'zod';
import { askedBeforeEachCall } from './gated-model.js';
import { clearTracingVariables, isTracingVariable } from './tracing-guard.js';

export { DEFAULT_TOOL_NAMES, SUPERSEDED_TEXT, ACCEPTED_TEXT, createCheckedAnswer, type AgentControl, type AgentRun, type AnswerCheck } from '@neburyx-kit/agent-kit';

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly schema: ZodObject<ZodRawShape>;
  /** What the model reads back. The product's gate runs behind it; an error it throws ends the run and is thrown to the caller. */
  readonly run: (args: Readonly<Record<string, unknown>>, request: ToolRequest, control: AgentControl) => Promise<string>;
}

export interface AgentRunOptions {
  readonly model: LibraryRunOptions['model'];
  readonly system: string;
  readonly user: string;
  readonly tools: readonly AgentTool[];
  readonly control: AgentControl;
  /** The model calls the run may make; on the last one only `finalTool` is offered. */
  readonly maxCalls: number;
  readonly finalTool: string;
  readonly signal: AbortSignal;
  readonly beforeCall?: LibraryRunOptions['beforeCall'];
  /** Awaited before each call of the model; one that throws ends the run with no call made and is thrown to the caller. */
  readonly beforeModelCall?: () => Promise<void>;
  readonly onTrim?: LibraryRunOptions['onTrim'];
  /** Called and awaited for each call the loop refuses before it asks a tool to run; one that throws ends the turn and is thrown to the caller. */
  readonly onRefused?: LibraryRunOptions['onRefused'];
  /** Awaited before the first model call and before each one that follows a tool or a refused call; one that rejects ends the turn and is thrown to the caller, with nothing more sent. */
  readonly beforeModelCall?: (() => Promise<void>) | undefined;
}

/**
 * Hands the operator's tracing opt-in to the library's guard. The product's guard has already taken the tracing variables out of the environment and put back only those the opt-in passes on, so what is in the environment
 * now is exactly what the operator opted in: the library, which starts from an empty state of its own, is told the same and keeps exactly those variables when its loop clears the environment.
 */
function mirrorTracingOptIn(): void {
  mirrorTracingSetting(Object.keys(process.env).some(isTracingVariable));
}

/**
 * One turn of the library's agent loop over exactly the tools given: the model is offered only those tools, a call to any other name is refused before anything runs, and a tool's error ends the turn and is thrown from here.
 * No budget of the library is passed: the caller keeps its own counters and the call limit is `maxCalls`.
 */
export async function runAgent(options: AgentRunOptions): Promise<AgentRun> {
  clearTracingVariables();
  mirrorTracingOptIn();
  const byName = new Map(options.tools.map((entry) => [entry.name, entry]));
  const { beforeModelCall, onRefused } = options;
  /** What a tool or a refused call gives back goes to the model next, unless the loop has stopped. */
  const beforeNext = async (): Promise<void> => {
    if (!options.control.stop) await beforeModelCall?.();
  };
  await beforeModelCall?.();
  return runLibraryAgent({
    model: options.beforeModelCall === undefined ? options.model : askedBeforeEachCall(options.model, options.beforeModelCall),
    system: options.system,
    user: options.user,
    tools: options.tools.map(({ name, description, schema }) => ({ name, description, schema })),
    dispatch: async (request) => {
      const entry = byName.get(request.name);
      if (entry === undefined) throw new Error(`no tool named ${request.name} was offered`);
      // a cancel that came while an earlier tool of the same response ran ends the turn before this one starts
      options.signal.throwIfAborted();
      const result = await entry.run(request.args, request, options.control);
      await beforeNext();
      return result;
    },
    control: options.control,
    maxCalls: options.maxCalls,
    finalTool: options.finalTool,
    signal: options.signal,
    ...(options.beforeCall === undefined ? {} : { beforeCall: options.beforeCall }),
    ...(options.onTrim === undefined ? {} : { onTrim: options.onTrim }),
    ...(onRefused === undefined && beforeModelCall === undefined
      ? {}
      : {
          onRefused: async (refusal) => {
            await onRefused?.(refusal);
            await beforeNext();
          },
        }),
  });
}
