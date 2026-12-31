import { entityViewKey, type AiDataExample } from '@neburyx/contracts';
import { withView } from '../assistant/context.js';
import { routerInstructionsOf, routerValuesOf } from '../assistant/router.js';
import { typeLinesOf } from '../assistant/type-lines.js';
import { OVERVIEW_REQUEST } from '../assistant/verdict-overview.js';
import { viewSectionOf, viewValuesOf } from '../assistant/view-answer.js';
import { assembleText } from '../case-summary/assemble.js';
import type { SummaryInstructions } from '../case-summary/instructions.js';
import { buildPatternCatalog } from '../patterns/catalog.js';
import { EXAMPLE_PATTERNS, EXAMPLE_PLACEHOLDERS, EXAMPLE_READING, EXAMPLE_ROUTER_MESSAGE, EXAMPLE_SOURCE_ID, EXAMPLE_SUMMARY_SENTENCE, EXAMPLE_TYPES, EXAMPLE_VIEW_MESSAGE } from './fixtures.js';

/** What the running configuration settles of the assistant's requests; every text of a file of the operator's is already a placeholder. */
export interface AssistantShown {
  readonly routerPrompt: string;
  /** Whether a request holds the questions of the source. */
  readonly hasQuestions: boolean;
  readonly multiRead: boolean;
  readonly hasDescriptions: boolean;
  readonly view: SummaryInstructions;
  readonly overview: SummaryInstructions;
}

const example = (title: string, instructions: string, values: string): AiDataExample => ({ feature: 'assistant', title, sections: [{ title: 'Instructions', text: instructions }, { title: 'Content', text: values }] });

/** The router's request, the answer from the view with a summary attached and the overview, each as the runtime builds it, over a made-up view. */
export function assistantExamples(shown: AssistantShown): readonly AiDataExample[] {
  const refs = { entities: EXAMPLE_READING.nodes.map((node) => node.ref), edges: EXAMPLE_READING.edges.map((edge) => edge.ref).filter((ref) => 'stableId' in ref), aggregates: [], derived: [] };
  const viewText = withView(undefined, refs, EXAMPLE_SOURCE_ID).viewText;
  const patternCatalog = buildPatternCatalog(EXAMPLE_PATTERNS)?.catalog.text;
  const router = example(
    'Assistant: choosing how to answer a message',
    routerInstructionsOf(shown.routerPrompt, shown.hasQuestions ? EXAMPLE_PLACEHOLDERS.classification : undefined, shown.multiRead).text,
    routerValuesOf({ message: EXAMPLE_ROUTER_MESSAGE, viewElementKeys: [], ...(viewText === undefined ? {} : { viewText }), ...(patternCatalog === undefined ? {} : { patternCatalog }) }),
  );
  const assembled = assembleText(EXAMPLE_READING);
  const selected = EXAMPLE_READING.nodes[0];
  const view = example(
    'Assistant: answering with an attached summary',
    shown.view.text,
    viewValuesOf({
      message: EXAMPLE_VIEW_MESSAGE,
      sourceId: EXAMPLE_SOURCE_ID,
      selection: selected === undefined ? [] : [entityViewKey(selected.ref)],
      assembled,
      typeLines: typeLinesOf(shown.hasDescriptions ? EXAMPLE_TYPES : undefined, assembled, EXAMPLE_VIEW_MESSAGE),
      section: viewSectionOf([{ position: 1, text: EXAMPLE_SUMMARY_SENTENCE, cites: [...assembled.keys.keys()], refs: [] }], undefined),
    }),
  );
  const overview = example('Assistant: an overview of the view', shown.overview.text, viewValuesOf({ message: OVERVIEW_REQUEST, sourceId: EXAMPLE_SOURCE_ID, selection: undefined, assembled, typeLines: typeLinesOf(undefined, assembled, OVERVIEW_REQUEST), section: viewSectionOf([], undefined) }));
  // the view answer runs only with an attached summary, which needs the case summary on
  return [router, { ...view, needs: 'summary' }, overview];
}
