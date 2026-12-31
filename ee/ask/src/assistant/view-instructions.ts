import { fileURLToPath } from 'node:url';
import { type SummaryInstructions } from '../case-summary/instructions.js';
import { exampleInstructions } from '../data-examples/instructions.js';
import { EXAMPLE_PLACEHOLDERS } from '../data-examples/fixtures.js';
import { instructionsBuilder, operatorTextOf, operatorTexts, shippedBesideOf, textOf, typologyOverrideOf } from '../case-summary/load-instructions.js';
import { namesHidden } from '../case-summary/withheld-names.js';
import { NOT_SENT, type SentText } from '../hidden-name-warning.js';

const SHIPPED_DIRECTORY = fileURLToPath(new URL('../../prompts/', import.meta.url));

const PROMPT_SETTING = 'NEBURYX_ASSISTANT_VIEW_PROMPT_FILE';
const TYPOLOGY_SETTING = 'NEBURYX_ASSISTANT_TYPOLOGY_FILE';
const SHIPPED_PROMPT = 'assistant-view.md';

/** The instructions of the view answer: the prompt, the typologies and the reply format, which is last whatever the other two say. It is the summary's format, so one check reads both. */
export type ViewInstructions = SummaryInstructions;

/** The items of the typology file's list (the lines that begin with `- `), kept apart so that the typology can also be read as a tool; the heading and the paragraph around them are not lines. */
export const typologyLinesOf = (text: string): readonly string[] => text.split('\n').flatMap((line) => (line.startsWith('- ') && line.slice(2).trim() !== '' ? [line.slice(2).trim()] : []));

export type ViewInstructionsLoad =
  | {
      readonly ok: true;
      /** The instructions with the typology of the operator's file when one is named, and none otherwise. */
      readonly instructions: ViewInstructions;
      readonly typology: readonly string[];
      /** The instructions for a source whose Ask folder holds the given typology text; the operator's file, when one is named, takes its place. */
      readonly instructionsFor: (sourceTypology: string, hiddenNames?: readonly string[]) => ViewInstructions;
      /** The instructions as they may be shown to anyone: a placeholder stands for each text of a file of the operator's. */
      readonly exampleFor: (hasSourceTypology: boolean) => ViewInstructions;
      /** The items of the typology of that source, the operator's file's when one is named. */
      readonly typologyFor: (sourceTypology: string, hiddenNames?: readonly string[]) => readonly string[];
      /** The prompt, when it is of a file the operator named. */
      readonly operatorText?: SentText;
      /** The typology, when it is of a file the operator named. */
      readonly operatorTypology?: SentText;
    }
  | { readonly ok: false; readonly problems: readonly string[] };

interface LoadOptions {
  /** Only a test sets this, to a folder that stands in for the one shipped with the product. */
  readonly shippedDirectory?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Reads the prompt from the file the operator names or else the one shipped with the product, and the typology text from the file the operator names (none shipped: with no file there is no typology section). A problem names the setting or the shipped file with the setting that replaces it, never a path or any text. */
export async function loadViewInstructions(options: LoadOptions = {}): Promise<ViewInstructionsLoad> {
  const directory = options.shippedDirectory ?? SHIPPED_DIRECTORY;
  const file = { path: `${directory}${SHIPPED_PROMPT}`, label: `the shipped ${SHIPPED_PROMPT} (replace it with ${PROMPT_SETTING})` };
  const prompt = await textOf(options.env, PROMPT_SETTING, file, true);
  const shipped = await shippedBesideOf(options.env, PROMPT_SETTING, file, prompt);
  const typology = await typologyOverrideOf(options.env, TYPOLOGY_SETTING);
  const problems = [...new Set([prompt, shipped, typology].filter((found): found is string => typeof found === 'string'))];
  if (typeof prompt === 'string' || typeof shipped === 'string' || typeof typology === 'string') return { ok: false, problems };
  const instructionsFor = instructionsBuilder(prompt.text, shipped.text, typology?.text);
  const typologyFor = (sourceTypology: string, hiddenNames?: readonly string[]): readonly string[] => {
    const held = typology?.text ?? sourceTypology;
    return namesHidden(held, hiddenNames) ? [] : typologyLinesOf(held);
  };
  const operatorPrompt = operatorTextOf(options.env, PROMPT_SETTING, prompt.text);
  const exampleFor = (hasSourceTypology: boolean): ViewInstructions => exampleInstructions(operatorPrompt === undefined ? prompt.text : EXAMPLE_PLACEHOLDERS.viewPrompt, typology?.text, hasSourceTypology);
  return { ok: true, instructions: instructionsFor(''), typology: typologyFor(''), instructionsFor, typologyFor, exampleFor, ...operatorTexts(operatorPrompt, typology === undefined ? undefined : operatorTextOf(options.env, TYPOLOGY_SETTING, typology.text, NOT_SENT)) };
}
