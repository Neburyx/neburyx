import type { AiNotesCapability, CaseSummarizer } from '@neburyx/contracts';
import type { AgentRun } from '@neburyx/ee-assistant-agent';
import { AIMessage, KNOWN_REMOVED_FRAMEWORK_TOOLS, fakeModel, toolListFailures } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, ok, offerOf, rig, V } from '../testing/assistant-rig.js';
import { standInTool, starterOffer } from '../testing/starter-stand-in.js';
import { ALLOWED_TOOL_NAMES, allowedToolNames } from '../testing/tool-allowlist.js';

afterAll(removeAskFolders);

const notes: AiNotesCapability = { append: () => Promise.reject(new Error('no')), canWrite: () => Promise.resolve(undefined), read: () => Promise.resolve({ entries: [], version: 1, save: { state: 'unsaved', savedAt: null } }) };
const summarizer: CaseSummarizer = { maxElements: 300, availability: () => ({ available: true }), summarize: () => Promise.reject(new Error('no')) };
const PATTERN = offerOf('11111111-1111-4111-8111-111111111111', 'Mine');

/** A turn of the real application over a scripted model that records the tools it is bound to, with an Ask folder, a saved pattern, notes, the summary and a typology. */
async function turnOf(script: (model: ReturnType<typeof fakeModel>) => ReturnType<typeof fakeModel>, maxCalls?: number, starter?: ReturnType<typeof standInTool>[]): Promise<{ readonly run: AgentRun; readonly sent: string[][] }> {
  const sent: string[][] = [];
  const model = script(fakeModel());
  const original = model.bindTools.bind(model);
  model.bindTools = ((tools: Parameters<typeof original>[0]) => {
    sent.push(tools.map((entry) => ('name' in entry ? String(entry.name) : '')).sort());
    return original(tools);
  }) as typeof model.bindTools;
  let run: AgentRun | undefined;
  const r = await rig({ reply: ok('{"route":"view"}'), patterns: [PATTERN], typology: ['A line of the typology'], agent: { model, ...(starter === undefined ? {} : { starter: starterOffer(starter) }), ...(maxCalls === undefined ? {} : { maxCalls }), onRun: (ran) => (run = ran) } });
  await answerOf(r.route.handler(r.request(VIEW_BODY, { aiNotes: notes, caseSummarizer: summarizer })));
  if (run === undefined) throw new Error('the turn made no agent run');
  return { run, sent };
}

describe('the tools the Assistant offers a model', () => {
  it('are exactly the allowlist at the sent capture, and the allowlist plus the known removed framework tools at the assembled capture', async () => {
    const { run, sent } = await turnOf((model) => model.respond(new AIMessage('Done.')));
    expect(toolListFailures({ allowed: ALLOWED_TOOL_NAMES, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: run.assembled, sent, requireAllOnFirst: true })).toEqual([]);
    expect([...(sent[0] ?? [])].sort()).toEqual([...ALLOWED_TOOL_NAMES].sort());
    expect([...(run.assembled[0] ?? [])].sort()).toEqual([...ALLOWED_TOOL_NAMES, ...KNOWN_REMOVED_FRAMEWORK_TOOLS].sort());
  });

  it('are `answer` alone on the last allowed call, while the framework still assembles the full list', async () => {
    // the router takes one call; two agent calls are allowed: a read, then the last call
    const { run, sent } = await turnOf((model) => model.respondWithTools([{ name: 'view', args: {} }]).respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } }]).respond(new AIMessage('Done.')), 3);
    expect(run.assembled.at(-1)).toEqual(run.assembled[0]);
    expect(toolListFailures({ allowed: ALLOWED_TOOL_NAMES, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: run.assembled, sent, requireAllOnFirst: true, lastCallOnly: 'answer' })).toEqual([]);
    expect(sent.at(-1)).toEqual(['answer']);
  });

  it('fail the check naming a tool that is missing from what was sent, so a removed registry entry is caught', async () => {
    const { run, sent } = await turnOf((model) => model.respond(new AIMessage('Done.')));
    const without = sent.map((names) => names.filter((name) => name !== 'typology'));
    expect(toolListFailures({ allowed: ALLOWED_TOOL_NAMES, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: run.assembled, sent: without, requireAllOnFirst: true })).toEqual(['request 1: the model was not sent "typology", which is missing from the allowlist\'s tools']);
  });

  it('fail the check naming a tool that was sent and is not on the allowlist, so an added tool is caught', async () => {
    const { run, sent } = await turnOf((model) => model.respond(new AIMessage('Done.')));
    const withExtra = sent.map((names) => [...names, 'delete']);
    expect(toolListFailures({ allowed: ALLOWED_TOOL_NAMES, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: run.assembled, sent: withExtra, requireAllOnFirst: true })).toEqual(['request 1: the model was sent "delete", which is extra: it is not on the allowlist']);
  });

  it('pass with a starter tool omitted, and fail naming the alias of a starter tool that is offered without being allowed', async () => {
    const { run, sent } = await turnOf((model) => model.respond(new AIMessage('Done.')));
    const check = (lists: string[][]) => toolListFailures({ allowed: ALLOWED_TOOL_NAMES, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: run.assembled, sent: lists, requireAllOnFirst: true });
    expect(check(sent)).toEqual([]);
    expect(check(sent.map((names) => [...names, 'expand_starter']))).toHaveLength(sent.length);
  });

  it('fail the check naming each starter read tool of agent mode that is sent to the Assistant, which is offered its product tools and none of them', async () => {
    const { run, sent } = await turnOf((model) => model.respond(new AIMessage('Done.')));
    const check = (lists: string[][]) => toolListFailures({ allowed: ALLOWED_TOOL_NAMES, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: run.assembled, sent: lists, requireAllOnFirst: true });
    for (const starter of ['get_elements', 'search_entities']) {
      expect(ALLOWED_TOOL_NAMES).not.toContain(starter);
      expect(check(sent.map((names) => [...names, starter]))).toEqual(sent.map((_, index) => `request ${index + 1}: the model was sent "${starter}", which is extra: it is not on the allowlist`));
    }
  });

  it('are the allowlist plus the starter tools the dispatch offers when a turn offers them, and a starter tool not named is extra', async () => {
    const { run, sent } = await turnOf((model) => model.respond(new AIMessage('Done.')), undefined, [standInTool()]);
    const check = (allowed: readonly string[]) => toolListFailures({ allowed, knownRemoved: KNOWN_REMOVED_FRAMEWORK_TOOLS, assembled: run.assembled, sent, requireAllOnFirst: true });
    expect(check(allowedToolNames(['count_keys']))).toEqual([]);
    expect(check(allowedToolNames()).join(' ')).toContain('"count_keys"');
    expect([...(sent[0] ?? [])]).toContain('count_keys');
  });
});
