import { buildSummaryInstructions, type SummaryInstructions } from '../case-summary/instructions.js';
import { EXAMPLE_PLACEHOLDERS } from './fixtures.js';

/** Instructions as they may be shown: the prompt as given, and the placeholder for the typology where a request would hold one, the operator's file taking the place of a source folder's. */
export function exampleInstructions(shownPrompt: string, operatorTypology: string | undefined, hasSourceTypology: boolean): SummaryInstructions {
  const held = operatorTypology ?? (hasSourceTypology ? EXAMPLE_PLACEHOLDERS.typology : '');
  return buildSummaryInstructions(shownPrompt, held.trim() === '' ? '' : EXAMPLE_PLACEHOLDERS.typology);
}
