import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, ok, rig } from '../testing/assistant-rig.js';
import { ALLOWED_TOOL_NAMES } from '../testing/tool-allowlist.js';
import { PATH_TOOL_OF_MODE, STARTER_READS, STARTER_TWINS, offeredTwiceFailures, pathToolFailures, twinsOf } from './starter-offering.js';
import { TEMPLATE_TOOL_LIST } from './tool-templates.js';

afterAll(removeAskFolders);

/** The names the real turn sends a scripted model to bind, on the data model the suite runs on (the invented one, or the pack `NEBURYX_TEST_PACK` names). */
async function offeredToTheAssistant(): Promise<readonly string[]> {
  const sent: string[][] = [];
  const model = fakeModel().respond(new AIMessage('Done.'));
  const original = model.bindTools.bind(model);
  model.bindTools = ((tools: Parameters<typeof original>[0]) => {
    sent.push(tools.map((entry) => ('name' in entry ? String(entry.name) : '')).sort());
    return original(tools);
  }) as typeof model.bindTools;
  const r = await rig({ reply: ok('{"route":"view"}'), agent: { model } });
  await answerOf(r.route.handler(r.request(VIEW_BODY)));
  return sent[0] ?? [];
}

describe('the starter read tools and the tools the Assistant is offered', () => {
  it('have a twin table derived from one rule: a starter tool that runs a catalog template has the template tool of that template, and get_elements has none', () => {
    expect(STARTER_TWINS).toEqual([
      { starter: 'get_elements', twins: [] },
      { starter: 'search_entities', twins: ['search'] },
      { starter: 'expand', twins: ['expand'] },
      { starter: 'find_paths', twins: ['shortest-paths'] },
    ]);
    for (const starter of STARTER_READS) {
      if (starter.read.kind === 'template') {
        const { template } = starter.read;
        expect(TEMPLATE_TOOL_LIST.some((tool) => tool.template === template)).toBe(true);
        expect(twinsOf(starter)).toEqual(TEMPLATE_TOOL_LIST.filter((tool) => tool.template === template).map((tool) => tool.name));
      }
    }
  });

  it('keep every template tool that runs the template of a starter tool as that starter tool\'s twin, so a new pair cannot be added to the Assistant unnoticed', () => {
    const named = new Set(STARTER_TWINS.flatMap((entry) => entry.twins));
    for (const tool of TEMPLATE_TOOL_LIST) {
      const runsAStarterTemplate = STARTER_READS.some((starter) => starter.read.kind === 'template' && starter.read.template === tool.template);
      expect(named.has(tool.name)).toBe(runsAStarterTemplate);
    }
  });

  it('offer the Assistant its product tools: the twins of the starter tools are offered, none of the three starter tools is, and nothing outside the allowlist is offered', async () => {
    const offered = await offeredToTheAssistant();
    // the full allowlist is checked by tool-allowlist.test.ts with notes, summary, typology and a saved pattern; here, nothing outside it is offered
    expect(offered.filter((name) => !ALLOWED_TOOL_NAMES.includes(name))).toEqual([]);
    expect(offered).toContain('search');
    expect(offered).toContain('expand');
    expect(offered).not.toContain('get_elements');
    expect(offered).not.toContain('search_entities');
    expect(offered).toContain('shortest-paths');
    expect(offered).not.toContain('find_paths');
    expect(pathToolFailures('assistant', offered.map((name) => ({ name, kind: 'read', operation: name })))).toEqual([]);
    expect(offeredTwiceFailures(offered)).toEqual([]);
  });

  it('fail a list that offers a starter tool to the Assistant, or a pair under two names', () => {
    expect(offeredTwiceFailures([...ALLOWED_TOOL_NAMES, 'get_elements'])).toEqual(['the starter tool "get_elements" is offered to the Assistant']);
    expect(offeredTwiceFailures([...ALLOWED_TOOL_NAMES, 'search_entities'])).toEqual(['the starter tool "search_entities" is offered to the Assistant', '"search_entities" and its twin "search" are both offered']);
    expect(offeredTwiceFailures(['search', 'expand', 'shortest-paths'])).toEqual([]);
    expect(offeredTwiceFailures([...ALLOWED_TOOL_NAMES, 'find_paths'])).toEqual(['the starter tool "find_paths" is offered to the Assistant', '"find_paths" and its twin "shortest-paths" are both offered']);
  });

  it('list one path tool for each mode with the one operation it is bound to, and fail a second path tool, the other mode\'s tool or another binding', () => {
    const asTool = (name: string, operation = PATH_TOOL_OF_MODE.agent.operation) => ({ name, kind: 'read', operation });
    expect(pathToolFailures('agent', [asTool('get_elements', 'get_elements'), asTool('find_paths')])).toEqual([]);
    expect(pathToolFailures('assistant', [asTool('shortest-paths', 'shortest-paths')])).toEqual([]);
    expect(pathToolFailures('agent', [asTool('find_paths'), asTool('shortest-paths', 'shortest-paths')])).toEqual(['agent mode is offered more than one path tool: find_paths, shortest-paths', 'agent mode is offered "shortest-paths", which is the other mode\'s path tool']);
    expect(pathToolFailures('assistant', [asTool('find_paths')])).toEqual(['assistant mode is offered "find_paths", which is the other mode\'s path tool']);
    expect(pathToolFailures('agent', [asTool('find_paths', 'another_operation')])).toEqual(['"find_paths" is bound to read another_operation, not read find_paths_between']);
    expect(pathToolFailures('agent', [asTool('find_paths'), asTool('find_paths', 'another_operation')])).toEqual(['agent mode is offered more than one path tool: find_paths, find_paths', '"find_paths" is bound to read another_operation, not read find_paths_between']);
  });
});
