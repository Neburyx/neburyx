import { type AiDataExample } from '@neburyx/contracts';
import { z } from 'zod';
import { agentSystemOf, agentUserOf, answerToolSpecOf, productToolSpecOf, readResultOf } from '../assistant/agent-turn.js';
import { assembleResults, typeNamesOf } from '../assistant/tool-answer.js';
import { buildToolRegistry } from '../assistant/tool-registry.js';
import { typeLinesOf } from '../assistant/type-lines.js';
import { assembleText } from '../case-summary/assemble.js';
import { viewCoverageOf } from '../case-summary/coverage.js';
import type { SummaryInstructions } from '../case-summary/instructions.js';
import { EXAMPLE_PLACEHOLDERS, EXAMPLE_READING, EXAMPLE_ROUTER_MESSAGE, EXAMPLE_SOURCE, EXAMPLE_SOURCE_ID, EXAMPLE_TYPES } from './fixtures.js';

interface ToolStepsShown {
  readonly hasQuestions: boolean;
  readonly hasDescriptions: boolean;
  readonly view: SummaryInstructions;
}

const toolText = ({ description, schema }: ReturnType<typeof productToolSpecOf>): string => `${description}\n\n${JSON.stringify(schema instanceof z.ZodType ? z.toJSONSchema(schema) : schema, null, 2)}`;

/** The first request of the tool loop and what a read of the view adds to the next one, over a made-up view and the product's own reads. */
export function toolStepExamples(shown: ToolStepsShown): readonly AiDataExample[] {
  const registry = buildToolRegistry({ source: EXAMPLE_SOURCE, patterns: undefined, viewReadable: true, templateRunnable: () => true });
  const tools = [...registry.tools.map(productToolSpecOf), answerToolSpecOf(false)];
  const request = shown.hasDescriptions ? { typeDescriptions: () => EXAMPLE_TYPES } : {};
  const names = typeNamesOf(request, EXAMPLE_SOURCE_ID);
  const { assembled } = assembleResults([], assembleText(EXAMPLE_READING), names, viewCoverageOf(EXAMPLE_READING, names));
  const meaning = typeLinesOf(shown.hasDescriptions ? EXAMPLE_TYPES : undefined, assembled, EXAMPLE_ROUTER_MESSAGE).section;
  return [
    {
      feature: 'assistant',
      title: 'Assistant: tool steps, the first request',
      sections: [
        { title: 'Instructions', text: agentSystemOf(shown.view.text, shown.hasQuestions ? EXAMPLE_PLACEHOLDERS.classification : undefined) },
        { title: 'Content', text: agentUserOf(EXAMPLE_ROUTER_MESSAGE, undefined) },
        ...tools.map((tool) => ({ title: `Tool: ${tool.name}`, text: toolText(tool) })),
      ],
    },
    { feature: 'assistant', title: 'Assistant: tool steps, after a read', sections: [{ title: 'Added to the next request when the model reads the view', text: readResultOf(assembled, [], meaning) }] },
  ];
}
