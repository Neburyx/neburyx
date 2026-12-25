import type { CaseSummaryExportInput, CaseSummaryExportOutcome, ExportSummary, SummaryReading } from '@neburyx/contracts';
import { canonicalText } from '../questions/canonical.js';
import { retrievalLine, summaryLine } from './coverage.js';
import { CheckedTextRefused } from './judge.js';
import { statesNumber } from './notes-rule.js';
import { rejudge, type KeptSentence } from './rejudge.js';
import { openToken } from './token.js';
import type { TokenKeys } from './token-keys.js';

/** Whether a sentence states a number besides those in the names of the elements it cites, as the export reads them now. */
function statesFigure({ text, refs }: KeptSentence, reading: SummaryReading): boolean {
  const titles = new Map(reading.nodes.map((node) => [canonicalText(node.ref), node.display.title]));
  return statesNumber(text, refs.map((cite) => cite.ref), refs.flatMap((cite) => titles.get(canonicalText(cite.ref)) ?? []));
}

/**
 * The summary section of an export, from the sealed token of a draft and the export's own reading of the elements. The token opens only for this investigation, this person and the policy version in force, or the answer is the
 * one refusal. A sentence is kept only if every element it cites is among the nodes and edges the export holds (matched by reference through the token's inputs, never by key) and it still passes the checks of the draft against
 * the text assembled from the export's own reading: the names and ids it uses belong to that reading, its numbers are in the lines it cites, and a count that is not known drops it; the others are dropped without a message. A draft written unmasked keeps no sentence when the export masks any property, since a sentence may state a masked value in a form the checks cannot see.
 * Where the person's access hides a type, every sentence that states a number is dropped too, since it may count what they can no longer be shown, and the section holds no coverage.
 * Reads nothing and takes no charge: the reading is passed in.
 */
export function renderForExport(keys: TokenKeys, input: CaseSummaryExportInput, now: number): CaseSummaryExportOutcome {
  const opened = openToken(keys, input.token, { investigationId: input.investigationId, actorId: input.actorId, policyVersion: input.policyVersion, now });
  if (!opened.ok) return { status: 'refused' };
  const { payload } = opened;
  // evidence the library refuses is the one refusal: nothing is judged and no file is written
  let judged: ReturnType<typeof rejudge>;
  try {
    judged = rejudge(payload, input.reading);
  } catch (error) {
    if (error instanceof CheckedTextRefused) return { status: 'refused' };
    throw error;
  }
  const kept = input.restricted ? judged.kept.filter((sentence) => !statesFigure(sentence, input.reading)) : judged.kept;
  const dropped = payload.sentences.length - kept.length;
  const sentences: ExportSummary['sentences'] = kept.map((sentence) => ({ text: sentence.text, cites: [...sentence.refs] }));
  const section: ExportSummary = {
    label: 'AI-drafted',
    model: payload.modelRef,
    generatedAt: new Date(payload.generatedAt).toISOString(),
    ...(input.restricted ? {} : { coverage: { retrieval: retrievalLine(input.reading), summary: summaryLine(sentences.map((sentence) => ({ text: sentence.text, cites: sentence.cites.map((cite) => canonicalText(cite.ref)) })), input.reading) } }),
    sentences,
  };
  return { status: 'ok', section, runId: payload.runId, kept: sentences.length, dropped };
}
