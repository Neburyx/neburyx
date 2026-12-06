import { AIMessage, KNOWN_REMOVED_FRAMEWORK_TOOLS, fakeModel, toolListFailures } from '@neburyx-kit/agent-kit/testing';
import type { GraphNode } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS, createCheckedAnswer, runAgent, type AgentControl, type AgentTool, type HostTool } from '@neburyx/ee-assistant-agent';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SHAPES, analysisRig, link, node, rolesOf } from '../testing/analysis-rig.js';
import { ANALYSIS_TOOL_NAMES } from '../testing/tool-allowlist.js';

const SOURCE_TOTAL_PHRASES = ['source total', 'total in the source', 'the source has', 'the source contains', 'the source holds', 'whole source', 'entire source', 'all of the source', 'no more in the source'];
const REMOVED = [...KNOWN_REMOVED_FRAMEWORK_TOOLS, 'delete', 'edit_file', 'glob', 'grep', 'ls', 'write_file'];
const answerSchema = z.strictObject({ cites: z.array(z.string()) });

describe.each(SHAPES)('a scripted turn over the analysis tools, $name', (s) => {
  const fixture = () => {
    const nodes: GraphNode[] = Array.from({ length: 4 }, (_, index) => node(s.party, `t${index}`));
    return { nodes, edges: nodes.map((from, index) => link(s.plainRel, from, nodes[(index + 1) % 4] as GraphNode, `te${index}`)) };
  };

  async function turn(over: { readonly reserved?: readonly string[]; readonly script: (model: ReturnType<typeof fakeModel>) => ReturnType<typeof fakeModel>; readonly intent?: AgentTool; readonly extra?: HostTool }) {
    const rig = analysisRig({ ...fixture(), roles: rolesOf(s), settings: { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: 1 }, ...(over.reserved === undefined ? {} : { reserved: over.reserved }) });
    if (over.extra !== undefined) rig.dispatch.addTool(over.extra);
    const checked = createCheckedAnswer(async (args) => {
      const parsed = answerSchema.safeParse(args);
      const known = new Set(rig.coverage.records().map((record) => record.key));
      return parsed.success && parsed.data.cites.length > 0 && parsed.data.cites.every((key) => known.has(key)) ? { accepted: true, value: parsed.data.cites } : { accepted: false, reply: 'A cited key is not one this turn holds.' };
    });
    const hosted: AgentTool[] = rig.dispatch.offers().map((offer) => ({ name: offer.name, description: offer.description, schema: offer.schema, run: (_args, request, control) => rig.dispatch.dispatch(request, control) }));
    const tools: AgentTool[] = [...hosted, ...(over.intent === undefined ? [] : [over.intent]), { name: 'answer', description: 'Answers.', schema: answerSchema, run: (_args, request, control) => checked.handle(request, control) }];
    const sent: string[][] = [];
    const messages: string[] = [];
    const model = over.script(fakeModel());
    const original = model.bindTools.bind(model);
    model.bindTools = ((bound: Parameters<typeof original>[0]) => {
      sent.push(bound.map((entry) => ('name' in entry ? String(entry.name) : '')).sort());
      return original(bound);
    }) as typeof model.bindTools;
    const control: AgentControl = { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false };
    const run = await runAgent({ model, system: 'You answer from the tools.', user: 'Question.', tools, control, maxCalls: 4, finalTool: 'answer', signal: new AbortController().signal, onRefused: (refusal) => rig.dispatch.onRefused(refusal, 'answer'), beforeCall: (request) => (messages.push(...request.messages), true) });
    return { rig, run, sent, messages, checked, control };
  }
  const two = (model: ReturnType<typeof fakeModel>) => model.respondWithTools([{ name: 'rank_and_group', args: {} }, { name: 'find_cycles', args: {} }]).respondWithTools([{ name: 'answer', args: { cites: ['c1', 'c2'] } }]).respond(new AIMessage('Done.'));

  it('offers the model exactly the four analysis tools and the answer tool, checked by the production allowlist check', async () => {
    const { run, sent } = await turn({ script: two });
    expect(toolListFailures({ allowed: [...ANALYSIS_TOOL_NAMES, 'answer'], knownRemoved: REMOVED, assembled: run.assembled, sent, requireAllOnFirst: true })).toEqual([]);
  });

  it('names a fifth tool added through the same registration path as not allowed', async () => {
    const base = analysisRig({ ...fixture(), roles: rolesOf(s) }).tools.find_cycles;
    const fifth: HostTool = { ...base, implementation: { ...base.implementation, descriptor: { ...(base.implementation.descriptor as object), name: 'fifth_analysis' } as typeof base.implementation.descriptor } };
    const { run, sent } = await turn({ script: two, extra: fifth });
    expect(toolListFailures({ allowed: [...ANALYSIS_TOOL_NAMES, 'answer'], knownRemoved: REMOVED, assembled: run.assembled, sent, requireAllOnFirst: true })).toEqual([1, 2].flatMap((n) => [`request ${n}: the framework assembled "fifth_analysis", which is extra: neither allowed nor a known framework tool that is removed`]).concat([1, 2].map((n) => `request ${n}: the model was sent "fifth_analysis", which is extra: it is not on the allowlist`)));
  });

  it('accepts an answer that cites the distinct coverage keys of two analyses of the turn, and refuses a key the turn does not hold', async () => {
    const { rig, checked, control, run } = await turn({ script: two });
    expect(rig.coverage.records().map((record) => record.key)).toEqual(['c1', 'c2']);
    expect(checked.value()).toEqual(['c1', 'c2']);
    expect(control.answered).toBe(true);
    expect(run.end).toBe('answered');
    const refused = await turn({ script: (model) => model.respondWithTools([{ name: 'find_cycles', args: {} }]).respondWithTools([{ name: 'answer', args: { cites: ['c9'] } }]).respondWithTools([{ name: 'answer', args: { cites: ['c1'] } }]).respond(new AIMessage('Done.')) });
    expect(refused.checked.value()).toEqual(['c1']);
  });

  it('puts into the messages the model reads the sentence of each result that says every count is of the input read, and no total of the source', async () => {
    const { messages } = await turn({ script: two });
    const read = messages.join('\n');
    expect(read.match(/never of the source/g)?.length).toBeGreaterThanOrEqual(2);
    expect(read).toContain('The input read holds 4 nodes and 4 links');
    for (const phrase of SOURCE_TOTAL_PHRASES) expect(read.toLowerCase()).not.toContain(phrase);
  });

  it('runs the intent\'s own implementation on a name the intent holds, and the starter\'s never', async () => {
    const intent = vi.fn(async () => 'the intent ran');
    const holder: AgentTool = { name: 'find_cycles', description: 'The intent.', schema: z.strictObject({}), run: () => intent() };
    const { rig, messages } = await turn({ reserved: ['find_cycles'], intent: holder, script: (model) => model.respondWithTools([{ name: 'find_cycles', args: {} }]).respondWithTools([{ name: 'rank_and_group', args: {} }]).respondWithTools([{ name: 'answer', args: { cites: ['c1'] } }]).respond(new AIMessage('Done.')) });
    expect(intent).toHaveBeenCalledTimes(1);
    expect(rig.inputs).toHaveLength(1);
    expect(rig.events.map((event) => JSON.stringify(event.detail))).not.toContain('find_cycles');
    expect(messages.join('\n')).toContain('the intent ran');
  });
});
