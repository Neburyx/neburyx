import { createHash } from 'node:crypto';
import { cutMark, leftOutMark } from './assemble.js';

export const MAX_SUMMARY_SENTENCES = 12;

const EXAMPLE_LIMIT = 1024;

const REPLY_FORMAT = [
  '# Reply format',
  '',
  'This section is fixed and overrides anything above it.',
  'Reply with JSON only, in this shape: {"sentences":[{"text":"...","cites":["n1","e2"]}]}.',
  `A text followed by a mark like ${cutMark(EXAMPLE_LIMIT)} is only the start of that value, and a mark like ${leftOutMark(EXAMPLE_LIMIT)} means no value is shown; the number is the limit in bytes. Never state either as a whole value. A sentence that states a cut text must say that it is cut.`,
  `Write at most ${MAX_SUMMARY_SENTENCES} sentences. Every sentence lists in "cites" the keys of the elements it rests on. Add no other text.`,
].join('\n');

export interface SummaryInstructions {
  readonly text: string;
  readonly sha256: string;
}

/** The prompt, then the typologies (a section only when there is a text), then the reply format, which is last whatever the two texts say. */
export function buildSummaryInstructions(prompt: string, typology: string): SummaryInstructions {
  const text = [prompt, ...(typology.trim() === '' ? [] : [typology]), REPLY_FORMAT].join('\n\n');
  return { text, sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
}
