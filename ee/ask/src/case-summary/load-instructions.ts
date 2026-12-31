import { ASK_FOLDER_LIMITS } from '@neburyx/contracts';
import { fileURLToPath } from 'node:url';
import { EXAMPLE_PLACEHOLDERS } from '../data-examples/fixtures.js';
import { readText } from '../folder/load.js';
import { NOT_SENT, type SentText } from '../hidden-name-warning.js';
import { buildSummaryInstructions, type SummaryInstructions } from './instructions.js';
import { namesHidden } from './withheld-names.js';

const SHIPPED_DIRECTORY = fileURLToPath(new URL('../../prompts/', import.meta.url));

const PROMPT_SETTING = 'NEBURYX_SUMMARY_PROMPT_FILE';
const TYPOLOGY_SETTING = 'NEBURYX_SUMMARY_TYPOLOGY_FILE';

const SHIPPED_PROMPT = 'summary-prompt.md';

export type InstructionsLoad =
  | {
      readonly ok: true;
      /** The instructions with the typology of the operator's file when one is named, and none otherwise. */
      readonly instructions: SummaryInstructions;
      /** The instructions for a source whose Ask folder holds the given typology text; the operator's file, when one is named, takes its place. */
      readonly instructionsFor: (sourceTypology: string, hiddenNames?: readonly string[]) => SummaryInstructions;
      /** The instructions as they may be shown to anyone: a placeholder stands for each text of a file of the operator's. */
      readonly exampleFor: (hasSourceTypology: boolean) => SummaryInstructions;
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

export type TextRead = { readonly text: string } | string;

/** One instruction text from the file the operator names or else the shipped one (none: no text, for a text the product ships none of); an empty prompt file is refused. */
export async function textOf(env: LoadOptions['env'], setting: string, shipped: { readonly path: string; readonly label: string } | undefined, isPrompt: boolean = setting === PROMPT_SETTING): Promise<TextRead> {
  const replacement = env?.[setting];
  if (replacement === undefined || replacement === '') return shipped === undefined ? { text: '' } : readText(shipped.path, shipped.label, ASK_FOLDER_LIMITS.classificationBytes);
  if (!replacement.startsWith('/')) return `${setting} must be an absolute path`;
  const read = await readText(replacement, setting, ASK_FOLDER_LIMITS.classificationBytes);
  if (isPrompt && typeof read !== 'string' && read.text.trim() === '') return `${setting}: the file is empty; the prompt carries the rules the model must follow`;
  return read;
}

const isNamed = (env: LoadOptions['env'], setting: string): boolean => (env?.[setting] ?? '') !== '';

/** The shipped prompt, read beside the operator's file when one is named: it is sent in that file's place to a person from whom the file names something hidden. */
export async function shippedBesideOf(env: LoadOptions['env'], setting: string, shipped: { readonly path: string; readonly label: string }, inUse: TextRead): Promise<TextRead> {
  return isNamed(env, setting) ? textOf({}, setting, shipped) : inUse;
}

/** A text read by `textOf` as one of the operator's own, which it is when the setting names a file. */
export function operatorTextOf(env: LoadOptions['env'], setting: string, text: string, instead = `${NOT_SENT}: the shipped prompt is used in its place`): SentText | undefined {
  return isNamed(env, setting) ? { from: setting, instead, partsFor: () => [text] } : undefined;
}

/** The members of a load that name the operator's own texts. */
export const operatorTexts = (prompt: SentText | undefined, typology?: SentText): { readonly operatorText?: SentText; readonly operatorTypology?: SentText } => ({
  ...(prompt === undefined ? {} : { operatorText: prompt }),
  ...(typology === undefined ? {} : { operatorTypology: typology }),
});

/** The operator's typology file, read when its setting is set; undefined when it is not, so that the typology of the source's own folder is used. */
export async function typologyOverrideOf(env: LoadOptions['env'], setting: string): Promise<TextRead | undefined> {
  const named = env?.[setting];
  return named === undefined || named === '' ? undefined : textOf(env, setting, undefined, false);
}

/**
 * The instructions of each typology text, built once: a source with no typology of its own shares the one with none. A prompt or a typology that names what is hidden from the person is left out in whole, the
 * shipped prompt standing for the prompt.
 */
export function instructionsBuilder(prompt: string, shipped: string, override: string | undefined): (sourceTypology: string, hiddenNames?: readonly string[]) => SummaryInstructions {
  const built = new Map<string, SummaryInstructions>();
  return (sourceTypology, hiddenNames) => {
    const sent = namesHidden(prompt, hiddenNames) ? shipped : prompt;
    const held = override ?? sourceTypology;
    const typology = namesHidden(held, hiddenNames) ? '' : held;
    const key = JSON.stringify([sent, typology]);
    const found = built.get(key) ?? buildSummaryInstructions(sent, typology);
    built.set(key, found);
    return found;
  };
}

/**
 * Reads the prompt from the file the operator names or else the one shipped with the product, and the typology text from the file the operator names (the product ships none: a pack may, and with no file there is no typology section). A problem names the setting or the shipped file with the setting that
 * replaces it, never a path or any text.
 */
export async function loadSummaryInstructions(options: LoadOptions = {}): Promise<InstructionsLoad> {
  const directory = options.shippedDirectory ?? SHIPPED_DIRECTORY;
  const file = { path: `${directory}${SHIPPED_PROMPT}`, label: `the shipped ${SHIPPED_PROMPT} (replace it with ${PROMPT_SETTING})` };
  const prompt = await textOf(options.env, PROMPT_SETTING, file);
  const shipped = await shippedBesideOf(options.env, PROMPT_SETTING, file, prompt);
  const typology = await typologyOverrideOf(options.env, TYPOLOGY_SETTING);
  const problems = [...new Set([prompt, shipped, typology].filter((found): found is string => typeof found === 'string'))];
  if (typeof prompt === 'string' || typeof shipped === 'string' || typeof typology === 'string') return { ok: false, problems };
  const instructionsFor = instructionsBuilder(prompt.text, shipped.text, typology?.text);
  const operatorPrompt = operatorTextOf(options.env, PROMPT_SETTING, prompt.text);
  const exampleFor = (hasSourceTypology: boolean): SummaryInstructions => {
    const held = typology?.text ?? (hasSourceTypology ? EXAMPLE_PLACEHOLDERS.typology : '');
    return buildSummaryInstructions(operatorPrompt === undefined ? prompt.text : EXAMPLE_PLACEHOLDERS.summaryPrompt, held.trim() === '' ? '' : EXAMPLE_PLACEHOLDERS.typology);
  };
  return { ok: true, instructions: instructionsFor(''), instructionsFor, exampleFor, ...operatorTexts(operatorPrompt, typology === undefined ? undefined : operatorTextOf(options.env, TYPOLOGY_SETTING, typology.text, NOT_SENT)) };
}
