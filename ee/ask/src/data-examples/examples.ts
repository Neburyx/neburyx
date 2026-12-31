import type { AiDataExample } from '@neburyx/contracts';
import { assembleText } from '../case-summary/assemble.js';
import type { SummaryInstructions } from '../case-summary/instructions.js';
import { classificationRequestOf } from '../classify/classifier.js';
import { buildPatternCatalog } from '../patterns/catalog.js';
import { EXAMPLE_PATTERNS, EXAMPLE_QUESTION, EXAMPLE_READING, EXAMPLE_SOURCE } from './fixtures.js';

/** The request of one question as the classifier builds it, over a made-up source and saved pattern. */
export function askExample(): AiDataExample {
  const request = classificationRequestOf(EXAMPLE_SOURCE, undefined, EXAMPLE_QUESTION, buildPatternCatalog(EXAMPLE_PATTERNS)?.catalog.text);
  return { feature: 'ask', title: 'Ask: a question', sections: [{ title: 'Instructions', text: request.instructions }, { title: 'Content', text: request.values }] };
}

/** The request of a case summary over a made-up view, with the instructions as they may be shown. */
export function summaryExample(instructions: SummaryInstructions): AiDataExample {
  return { feature: 'summary', title: 'Case summary: a view', sections: [{ title: 'Instructions', text: instructions.text }, { title: 'Content', text: assembleText(EXAMPLE_READING).text }] };
}
