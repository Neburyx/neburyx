import type { AskIntent, AskSourceFolder, HiddenTypes } from '@neburyx/contracts';
import { permitted } from './assistant/permitted-folder.js';
import { namesHidden } from './case-summary/withheld-names.js';

/** The questions of a source that are offered to the person. */
export const offeredIntents = (source: AskSourceFolder, hidden: HiddenTypes | undefined): readonly AskIntent[] => (hidden === undefined ? source.intents : source.intents.filter((intent) => permitted(intent, hidden)));

/** What tells the model the questions of a source: the operator's `classification.md` or, for a person from whom something it names is hidden, a list of the questions they may ask (undefined when there is none). */
export function questionsOf(source: AskSourceFolder, hidden: HiddenTypes | undefined): { readonly listed: boolean; readonly text: string | undefined } {
  const { text } = source.classification;
  if (hidden === undefined || !namesHidden(text, hidden.names)) return { listed: false, text };
  const lines = offeredIntents(source, hidden).map((intent) => `- \`${intent.name}\` (inputs: ${intent.parameters.join(', ')})${intent.label === undefined ? '' : `: ${intent.label}`}`);
  return { listed: true, text: lines.length === 0 ? undefined : lines.join('\n') };
}
