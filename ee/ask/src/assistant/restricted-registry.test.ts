import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { hiddenBeside, removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, ok, rig } from '../testing/assistant-rig.js';
import { createMemoryAssistantRunStore } from './run-store.js';

afterAll(removeAskFolders);

const INTENTS = {
  shared: { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: V.anchor, stableId: '$id' }, attributeType: 'shape', via: 'USES_SHAPE' } },
  gizmoLinks: { label: 'Gizmo holders', parameters: ['gizmoRef'], template: 'linked-entities', settings: { ref: { entityType: V.anchor, stableId: '$gizmoRef' }, targetType: 'gizmo', via: ['HOLDS_GIZMO'] } },
};
const HIDDEN = hiddenBeside({ entityTypes: ['gizmo'], relationshipTypes: ['HOLDS_GIZMO'], names: ['gizmo', 'HOLDS_GIZMO'] });
const restricted = { hiddenTypes: () => HIDDEN };

const boundText = (tool: { readonly name?: string; readonly description?: string; readonly schema?: unknown }): string => `${tool.name} ${tool.description} ${JSON.stringify(tool.schema instanceof z.ZodType ? z.toJSONSchema(tool.schema) : tool.schema)}`;

/** One agent turn, with everything any model was sent: the instructions and values of each call on record, the messages of the agent's model and the tools bound to it. */
async function turn(calls: readonly { name: string; args: Record<string, unknown> }[], over: object, reply = '{"route":"view"}') {
  let model = fakeModel();
  for (const call of calls) model = model.respondWithTools([call]);
  model = model.respond(new AIMessage('Done.'));
  const bound = vi.spyOn(model, 'bindTools');
  const store = createMemoryAssistantRunStore();
  const r = await rig({ reply: ok(reply), agent: { model, maxCalls: 8 }, runStore: store, intents: INTENTS, types: [V.anchor] });
  const answer = await answerOf(r.route.handler(r.request(VIEW_BODY, over)));
  const tools = bound.mock.calls.flatMap(([given]) => given as Parameters<typeof boundText>[0][]);
  const sent = [
    ...(store.runs[0]?.callStarts ?? []).flatMap((start) => [start.instructionsText, start.valuesText]),
    ...model.calls.flatMap((call) => call.messages.map((message) => JSON.stringify(message.content))),
    ...tools.map(boundText),
  ].join('\n');
  const toolReplies = (model.calls.at(-1)?.messages ?? []).filter((message) => message.type === 'tool').map((message) => String(message.content));
  return { answer, sent, names: tools.map((tool) => tool.name), toolReplies, reads: r.runs };
}

const view = { name: 'view', args: {} };
const answering = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } };

describe('the tools and the requests of a turn of a person with a hidden type', () => {
  it('name no intent, label, parameter or type that is hidden, in any request to a model', async () => {
    const open = await turn([view, answering], {});
    expect(open.names).toContain('gizmoLinks');
    expect(open.sent).toMatch(/gizmo holders/iu);
    const cut = await turn([view, answering], restricted);
    expect(cut.answer).toMatchObject({ status: 'answered' });
    expect(cut.names).toContain('shared');
    expect(cut.names).not.toContain('gizmoLinks');
    expect(cut.sent).not.toMatch(/gizmo/iu);
  });

  it('takes a call of a tool the person is not given as a call of a tool nothing declares', async () => {
    const replyTo = async (name: string): Promise<string | undefined> => (await turn([view, { name, args: { gizmoRef: 'A-1' } }, answering], restricted)).toolReplies[1]?.replaceAll(name, '<tool>');
    const hidden = await replyTo('gizmoLinks');
    expect(hidden).toBeDefined();
    expect(hidden).toBe(await replyTo('noSuchRead'));
  });

  it('takes a question of what a hidden type means as one of a type the source does not declare', async () => {
    const asked = (type: string) => turn([view, answering], restricted, JSON.stringify({ route: 'meaning', types: [type] }));
    const [hidden, undeclared] = [await asked('gizmo'), await asked('nonexistent')];
    expect(hidden.answer).toMatchObject({ status: 'answered', route: 'view' });
    expect(hidden.answer).toEqual(undeclared.answer);
    expect(hidden.sent).not.toMatch(/gizmo/iu);
  });

  it('refuses a citation of a description it was not given', async () => {
    const citing = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }, { text: 'A gizmo is a thing that is held.', cites: ['m9'] }] }] } };
    const cut = await turn([view, citing], restricted);
    expect(JSON.stringify(cut.answer)).not.toMatch(/gizmo|m9/iu);
  });
});
