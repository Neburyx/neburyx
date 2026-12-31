import { fileURLToPath } from 'node:url';
import type { SummaryInstructions } from '../case-summary/instructions.js';
import { EXAMPLE_PLACEHOLDERS } from '../data-examples/fixtures.js';
import { exampleInstructions } from '../data-examples/instructions.js';
import { instructionsBuilder, operatorTextOf, operatorTexts, shippedBesideOf, textOf } from '../case-summary/load-instructions.js';
import type { SentText } from '../hidden-name-warning.js';

const SHIPPED_DIRECTORY = fileURLToPath(new URL('../../prompts/', import.meta.url));

const PROMPT_SETTING = 'NEBURYX_ASSISTANT_OVERVIEW_PROMPT_FILE';
const SHIPPED_PROMPT = 'assistant-overview.md';

/** The instructions of the overview beside a verdict refusal: the prompt and the reply format, which is last whatever the prompt says. It is the summary's format, so one check reads every answer from the view. */
export type OverviewInstructions = SummaryInstructions;

export type OverviewInstructionsLoad =
  | { readonly ok: true; readonly instructions: OverviewInstructions; readonly instructionsFor: (hiddenNames?: readonly string[]) => OverviewInstructions; readonly example: OverviewInstructions; readonly operatorText?: SentText }
  | { readonly ok: false; readonly problems: readonly string[] };

interface LoadOptions {
  /** Only a test sets this, to a folder that stands in for the one shipped with the product. */
  readonly shippedDirectory?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Reads the prompt from the file the operator names or else the one shipped with the product. A problem names the setting or the shipped file with the setting that replaces it, never a path or any text. */
export async function loadOverviewInstructions(options: LoadOptions = {}): Promise<OverviewInstructionsLoad> {
  const directory = options.shippedDirectory ?? SHIPPED_DIRECTORY;
  const file = { path: `${directory}${SHIPPED_PROMPT}`, label: `the shipped ${SHIPPED_PROMPT} (replace it with ${PROMPT_SETTING})` };
  const prompt = await textOf(options.env, PROMPT_SETTING, file, true);
  const shipped = await shippedBesideOf(options.env, PROMPT_SETTING, file, prompt);
  if (typeof prompt === 'string' || typeof shipped === 'string') return { ok: false, problems: [...new Set([prompt, shipped].filter((found): found is string => typeof found === 'string'))] };
  const built = instructionsBuilder(prompt.text, shipped.text, undefined);
  const instructionsFor = (hiddenNames?: readonly string[]): OverviewInstructions => built('', hiddenNames);
  const operatorPrompt = operatorTextOf(options.env, PROMPT_SETTING, prompt.text);
  const example = exampleInstructions(operatorPrompt === undefined ? prompt.text : EXAMPLE_PLACEHOLDERS.overviewPrompt, undefined, false);
  return { ok: true, instructions: instructionsFor(), instructionsFor, example, ...operatorTexts(operatorPrompt) };
}
