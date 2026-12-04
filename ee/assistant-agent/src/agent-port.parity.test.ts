import { describe, expect, it } from 'vitest';
import { AIMessage } from '@langchain/core/messages';
import { fakeModel } from '@langchain/core/testing';
import { z } from 'zod';
import { runAgent as runOld } from './agent-run.js';
import { runAgent as runNew, type AgentControl, type AgentTool } from './agent-port.js';

const reader = (log: string[]): AgentTool => ({ name: 'read_view', description: 'Reads the view.', schema: z.object({}), run: () => { log.push('read'); return Promise.resolve('1 element'); } });
const answerTool = (log: string[], control: AgentControl, stopOnAnswer: boolean): AgentTool => ({ name: 'answer', description: 'Gives the answer.', schema: z.object({ text: z.string() }), run: (args) => { log.push(`answer:${String(args['text'])}`); control.stop ||= stopOnAnswer; return Promise.resolve('Checked.'); } });
const controlOf = (): AgentControl => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });

type Script = () => ReturnType<typeof fakeModel>;
const SCRIPTS: Readonly<Record<string, { model: Script; maxCalls: number; stopOnAnswer: boolean; fitsFirst?: number }>> = {
  'a read, then an answer that ends the run': { model: () => fakeModel().respondWithTools([{ name: 'read_view', args: {} }]).respondWithTools([{ name: 'answer', args: { text: 'one' } }]), maxCalls: 6, stopOnAnswer: true },
  'a read, then an answer the model repeats after it was told it is kept': { model: () => fakeModel().respondWithTools([{ name: 'read_view', args: {} }]).respondWithTools([{ name: 'answer', args: { text: 'one' } }]).respondWithTools([{ name: 'answer', args: { text: 'two' } }]).respond(new AIMessage('Done.')), maxCalls: 6, stopOnAnswer: false },
  'the last call, where a read is asked for beside the answer': { model: () => fakeModel().respondWithTools([{ name: 'read_view', args: {} }]).respondWithTools([{ name: 'read_view', args: {} }, { name: 'answer', args: { text: 'x' } }]), maxCalls: 2, stopOnAnswer: true },
  'a name that is not a tool of the run': { model: () => fakeModel().respondWithTools([{ name: 'write_file', args: {} }]).respond(new AIMessage('Done.')), maxCalls: 6, stopOnAnswer: true },
  'arguments that do not fit': { model: () => fakeModel().respondWithTools([{ name: 'answer', args: { text: 7 } }]).respond(new AIMessage('Done.')), maxCalls: 6, stopOnAnswer: true },
};

describe('the library loop behind the port and the loop it replaces, on the same scripts', () => {
  it.each(Object.keys(SCRIPTS))('give the same run, the same calls to the tools and the same control, for %s', async (name) => {
    const script = SCRIPTS[name];
    if (script === undefined) throw new Error(`no script ${name}`);
    const oldLog: string[] = [];
    const oldControl = controlOf();
    const base = { system: 'rules', user: 'question', maxCalls: script.maxCalls, finalTool: 'answer', signal: new AbortController().signal };
    const before = await runOld({ ...base, model: script.model(), control: oldControl, tools: [reader(oldLog), answerTool(oldLog, oldControl, script.stopOnAnswer)] });
    const newLog: string[] = [];
    const newControl = controlOf();
    const after = await runNew({ ...base, model: script.model(), control: newControl, tools: [reader(newLog), answerTool(newLog, newControl, script.stopOnAnswer)] });
    const { end, ...rest } = after;
    expect(rest).toEqual(before);
    expect(newLog).toEqual(oldLog);
    expect({ ...newControl, answered: false }).toEqual(oldControl);
    expect(end).toBeTypeOf('string');
  });
});
