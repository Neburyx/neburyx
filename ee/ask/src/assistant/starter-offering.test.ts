import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, ok, rig } from '../testing/assistant-rig.js';
import { ALLOWED_TOOL_NAMES } from '../testing/tool-allowlist.js';
import { STARTER_READS, STARTER_TWINS, offeredTwiceFailures, twinsOf } from './starter-offering.js';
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
    expect(offeredTwiceFailures(offered)).toEqual([]);
  });

  it('fail a list that offers a starter tool to the Assistant, or a pair under two names', () => {
    expect(offeredTwiceFailures([...ALLOWED_TOOL_NAMES, 'get_elements'])).toEqual(['the starter tool "get_elements" is offered to the Assistant']);
    expect(offeredTwiceFailures([...ALLOWED_TOOL_NAMES, 'search_entities'])).toEqual(['the starter tool "search_entities" is offered to the Assistant', '"search_entities" and its twin "search" are both offered']);
    expect(offeredTwiceFailures(['search', 'expand'])).toEqual([]);
  });
});
