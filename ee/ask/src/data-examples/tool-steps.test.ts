import { entityViewKey, type AiDataExample, type ExtensionRequest, type SummaryReading } from '@neburyx/contracts';
import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildSummaryInstructions } from '../case-summary/instructions.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, answerOf, rig } from '../testing/assistant-rig.js';
import { EXAMPLE_PLACEHOLDERS, EXAMPLE_READING, EXAMPLE_ROUTER_MESSAGE, EXAMPLE_TYPES } from './fixtures.js';
import { toolStepExamples } from './tool-steps.js';

afterAll(removeAskFolders);

const inDemo = <T extends { readonly sourceId: string }>(ref: T): T => ({ ...ref, sourceId: 'demo' });
const READING: SummaryReading = {
  ...EXAMPLE_READING,
  nodes: EXAMPLE_READING.nodes.map((node) => ({ ...node, ref: inDemo(node.ref) })),
  edges: EXAMPLE_READING.edges.map((edge) => ({ ...edge, from: inDemo(edge.from), to: inDemo(edge.to), ref: 'stableId' in edge.ref ? inDemo(edge.ref) : edge.ref })),
};

const shape = ({ name, description, schema }: { name: string; description: string; schema: unknown }) => ({ name, description, schema: schema instanceof z.ZodType ? z.toJSONSchema(schema) : schema });
const textOf = (content: unknown): string => (typeof content === 'string' ? content : z.array(z.object({ text: z.string() })).parse(content).map((part) => part.text).join(''));
const section = (example: AiDataExample | undefined, title: string): string => example?.sections.find((found) => found.title === title)?.text ?? '';

describe('the examples of what the tool steps send', () => {
  it('are the first request and what a read of the view adds, captured at the chat model, with names in brackets for the operator’s texts', async () => {
    const model = fakeModel()
      .respondWithTools([{ name: 'view', args: {}, id: 'call-1' }])
      .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: 'Example item is in view.', cites: ['n1'] }] }] }, id: 'call-2' }])
      .respond(new AIMessage('Done.'));
    const bound: { name: string; description: string; schema: unknown }[][] = [];
    const bind = model.bindTools.bind(model);
    model.bindTools = (tools) => (bound.push(tools as (typeof bound)[number]), bind(tools));
    const r = await rig({ agent: { model, maxInputTokens: 200_000 } });
    const types = { ...EXAMPLE_TYPES, entityTypes: EXAMPLE_TYPES.entityTypes.map((type) => ({ ...type, description: 'MARK-DESCRIPTION' })) };
    const request = r.request({ ...VIEW_BODY, message: EXAMPLE_ROUTER_MESSAGE, viewElementKeys: READING.nodes.map((node) => entityViewKey(node.ref)) }, { typeDescriptions: () => types, readElements: (async () => READING) as unknown as NonNullable<ExtensionRequest['readElements']> });
    await answerOf(r.route.handler(request));
    const [first, second] = model.calls;

    const [shown, after] = toolStepExamples({ hasQuestions: true, hasDescriptions: true, view: buildSummaryInstructions(EXAMPLE_PLACEHOLDERS.viewPrompt, '') });
    const replaced = (text: string): string => text.replace('You answer from what was read. SENTINEL-AGENT-PROMPT', EXAMPLE_PLACEHOLDERS.viewPrompt).replace(/Choose the intent[^\n]*SENTINEL-CLASSIFICATION/u, EXAMPLE_PLACEHOLDERS.classification).replaceAll('MARK-DESCRIPTION', EXAMPLE_PLACEHOLDERS.typeDescription);
    expect(replaced(textOf(first?.messages[0]?.content))).toBe(section(shown, 'Instructions'));
    expect(textOf(first?.messages[1]?.content)).toBe(section(shown, 'Content'));
    expect(replaced(textOf(second?.messages.at(-1)?.content))).toBe(section(after, 'Added to the next request when the model reads the view'));

    const offered = new Map(bound[0]?.map((tool) => [tool.name, shape(tool)]));
    const examples = shown?.sections.filter((found) => found.title.startsWith('Tool: ')) ?? [];
    expect(examples.length).toBeGreaterThan(2);
    for (const { title, text } of examples) {
      const real = offered.get(title.slice('Tool: '.length));
      expect(`${real?.description}\n\n${JSON.stringify(real?.schema, null, 2)}`, title).toBe(text);
    }
    expect(JSON.stringify([shown, after])).not.toMatch(/MARK-|SENTINEL|byId|shared"/u);
  });
});
