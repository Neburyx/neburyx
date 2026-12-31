import { questionsOf } from '../offered-questions.js';
import { z } from 'zod';
import { ASSISTANT_LAST_CALL_SENTENCE, ASSISTANT_POINTER_SENTENCES, ASSISTANT_POINTERS, RELATIONSHIP_COUNT_LABEL, type AskAnswer, type AssistantLimit, type AssistantPointer, type AssistantRead, type AuditSink, type SummaryReading, type SummarySentence, sourceVersionNow, rethrowRulesFailure } from '@neburyx/contracts';
import { ACCEPTED_TEXT, AuditedModelFailure, createCheckedAnswer, createStepLedger, runAgent, type AgentChatModel, type AgentRun, type AgentControl, type AgentTool, type AnswerCheck, type ChatCallHook } from '@neburyx/ee-assistant-agent';
import { removalNoteOf, type CheckRunner, type RejectedSentence } from '@neburyx-kit/grounded-answers';
import { type AuditedCallContext } from '@neburyx/ee-ai-runtime';
import { isAuditUnavailableError } from '../audit-unavailable.js';
import { assembleText, estimateTokens, type AssembledText } from '../case-summary/assemble.js';
import { judgeCheck, judgedWithCuts, plainSentences } from '../case-summary/judge.js';
import { OFFERED_LABEL_WORDS, judgeTableRows, refusedLabelNote, rowSentenceOf, withEndsCited } from './table.js';
import { combineOutcomes, type BlocksAnswer, type JudgedBlock } from './answer-blocks.js';
import { parseBlocksInput } from './blocks.js';
import { viewCoverageOf } from '../case-summary/coverage.js';
import { assembleResults, answerBasisOf, failureOf, outcomeOfDraft, typeNamesOf, withElementsOfNotes, type ReadDone, type ToolAnswerOutcome } from './tool-answer.js';
import { readNotRead, readOfAnswer, readOfNothing, readOfNotes, readOfSummary, readOfTypology, readOfView } from './reads.js';
import { analysisSentenceOf, createStarterTurn, heldRefsOf, starterSentenceOf, elementsOfKeys, KEYED_ELEMENTS_DESCRIPTION, keyedElementsSchema, KEYED_ELEMENTS_TOOL, STARTER_LABELS, type StarterOffer } from './starter-turn.js';
import { analysisReadOf, starterReadOf, type StarterRead } from './starter-read.js';
import { afterReads, toolRegistryOf, type LoopOutcome, type ResumeState } from './turn-outcome.js';
import type { PlanStep } from './plan-token.js';
import type { Tool } from './tool-registry.js';
import { intentOfTool, runToolStep, subjectValuesOf, toldValuesOf, type StepOptions, type StepResult, type StepScope } from './tool-step.js';
import { productOutcomeOf } from './step-outcome.js';
import { screeningOfferOf, type ScreeningTurnOptions } from './screening-offer.js';
import { shareSteps, stepsOf } from './steps.js';
import { subjectSeen } from './told.js';
import { noDescriptionSentence, undescribedNamesOf } from './type-lines.js';
import { checkTurnAccess, isAccessRefusal, noteCheckRefused, type CheckRefusedReason, noteModelAnswer, noteTurn, notePropertyValuesSent, noteReplaying, noteStep, startModelCall } from './turn-audit.js';
import type { ViewInstructions } from './view-instructions.js';

const AGENT_AUDIT_ACTION = 'assistant.agent';
export const AGENT_PROMPT_ID = 'assistant.agent';
export const AGENT_PROMPT_VERSION = 1;
const ANSWER_TOOL = 'answer';
const REPLY_FORMAT_HEADING = '# Reply format';
const FINAL_TEXT = 'Done.';
const NOT_CHECKED = 'The answer could not be checked. Reply "Done."';
const NOT_ANSWERED = 'Nothing has been read yet. Read first, then call answer.';
const LIMIT_TEXT = 'Not read: this turn has reached its limit. Call answer now with what you have.';

/** What the model is told when `answer` removes sentences. A caller may replace it; the default says how many were removed and names each removed sentence with its reason. */
type RemovalFeedback = (outcome: { readonly kept: number; readonly removed: number; readonly verdictFound: boolean; readonly rejected: readonly RejectedSentence[]; readonly form?: RemovalForm; /** For an answer of several kinds of block: what was kept of each. */ readonly keptOf?: { readonly sentences: number; readonly items: number; readonly rows: number }; /** A list label was not shown. */ readonly labelRemoved?: boolean }) => string;

/** What the model is told to do with a removed sentence or row: the next answer replaces this one when any of its own is kept, so what is removed for a reason that can be mended is mended and sent again, and what no line can hold is left out. */
const RESEND_SENTENCES = 'Your next answer replaces this one if any of its sentences is kept: call answer again with every sentence you want shown, the kept ones and each removed one corrected as its reason says (copy a figure as the line writes it, with its label; cite every element a count or an all, each or latest sentence speaks of). Leave a sentence out when no line holds its figure, name or comparison, or when it states a conclusion; never add a cite only to keep it.';
const RESEND_TABLE = 'Your next answer replaces this one if any of its rows is kept: call answer again with the whole table, the kept rows and each removed row corrected as its reason says (a cell copies a figure of the lines its row cites, with its label). Leave a row out when no line holds its figure or name; never add a cite only to keep it.';
const VERDICT_LEFT_OUT = ' A sentence removed for verdict wording is left out, not reworded.';
const VERDICT_ROW_LEFT_OUT = ' A row removed for verdict wording is left out, not reworded.';

/** An answer of several kinds of block: the next answer replaces the whole of it, so it must hold every block again. */
const RESEND_BLOCKS = 'Your next answer replaces this whole answer if any of its sentences, items or rows is kept: call answer again with every block you want shown, each sentences block, list and table, the kept ones and each removed one corrected as its reason says (copy a figure as the line writes it, with its label; cite every element a count or an all, each or latest sentence speaks of; a cell copies a figure of the lines its row cites). Leave a sentence, an item or a row out when no line holds its figure, name or comparison; never add a cite only to keep it.';
const VERDICT_BLOCKS_LEFT_OUT = ' A sentence, an item or a row removed for verdict wording is left out, not reworded.';
const VERDICT_ITEM_LEFT_OUT = ' An item removed for verdict wording is left out, not reworded.';

type RemovalForm = 'sentences' | 'list' | 'table' | 'blocks';

const formOf = (inputs: readonly { readonly kind: 'sentences' | 'list' | 'table' }[]): RemovalForm => {
  const kinds = new Set(inputs.map((block) => block.kind));
  const only = [...kinds][0];
  return kinds.size === 1 && only !== undefined ? only : 'blocks';
};

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

const keptText = (kept: number, form: RemovalForm | undefined, keptOf: { readonly sentences: number; readonly items: number; readonly rows: number } | undefined): string => {
  if (form === 'blocks' && keptOf !== undefined) {
    const parts = [keptOf.sentences > 0 ? plural(keptOf.sentences, 'sentence', 'sentences') : undefined, keptOf.items > 0 ? plural(keptOf.items, 'item', 'items') : undefined, keptOf.rows > 0 ? plural(keptOf.rows, 'row', 'rows') : undefined].filter((part): part is string => part !== undefined);
    return parts.length === 0 ? '0 sentences' : parts.join(' and ');
  }
  return `${kept} ${form === 'table' ? 'rows' : form === 'list' ? 'items' : 'sentences'}`;
};

const LABEL_NOT_SHOWN = ' A list label was not shown: use one of the fixed headings ("Where it came from", "Details", "Notes") or plain words of the lines.';

const plainFeedback: RemovalFeedback = ({ kept, removed, verdictFound, rejected, form, keptOf, labelRemoved }) =>
  removed === 0
    ? `Checked: all ${keptText(kept, form, keptOf)} kept. Reply "${FINAL_TEXT}".`
    : `Checked: ${keptText(kept, form, keptOf)} kept, ${removed} removed${verdictFound ? ' (verdict wording found)' : ''}. ${form === 'blocks' ? RESEND_BLOCKS : form === 'table' ? RESEND_TABLE : RESEND_SENTENCES}${verdictFound ? (form === 'blocks' ? VERDICT_BLOCKS_LEFT_OUT : form === 'table' ? VERDICT_ROW_LEFT_OUT : form === 'list' ? VERDICT_ITEM_LEFT_OUT : VERDICT_LEFT_OUT) : ''}${labelRemoved === true ? LABEL_NOT_SHOWN : ''} Or reply "${FINAL_TEXT}" to leave the answer as it stands.${rejected.length === 0 ? '' : `\n${removalNoteOf(rejected)}`}`;

interface AgentTurnSettings {
  readonly maxCalls: number;
  readonly maxSteps: number;
  readonly maxInputTokens: number;
  /** The rows a turn may read from the source, or none when no limit is set. */
  readonly rowsAllowed?: number;
  readonly timeoutMs: number;
}

export interface AgentTurnOptions {
  /** The chat model of one turn, with the audit under it; undefined when the provider is not usable. */
  readonly model: (context: () => AuditedCallContext, trace: ChatCallHook['trace']) => Promise<AgentChatModel | undefined>;
  readonly modelRef: () => string | undefined;
  readonly instructions: (sourceId: string, hiddenNames?: readonly string[]) => ViewInstructions | undefined;
  /** `page` is the source's page as it is now, where the application says it. */
  readonly settings: (sourceId: string, page?: number) => AgentTurnSettings | undefined;
  readonly checks: CheckRunner;
  /** The durable writer the step events are stored on; a caller that gives none records no step events. The application always gives it. */
  readonly durable?: () => AuditSink | undefined;
  /** Screening against the operator's lists: where finished screenings are kept and the ceilings of one source. Absent, `screen_list` is never offered to a model. */
  readonly screening?: ScreeningTurnOptions;
  readonly removalFeedback?: RemovalFeedback;
  /** The starter tools offered beside the product's, when the turn has a ledger (`durable`); absent, none. */
  readonly starter?: StarterOffer;
  /** Called with the run of each turn after it ended: a test reads what the framework assembled and what was offered. */
  readonly onRun?: (run: AgentRun) => void;
}

export interface AgentTurnInput {
  readonly scope: StepScope;
  readonly message: string;
  readonly deadline: AbortSignal;
  readonly startedAt: number;
  /** The model calls the turn made before the agent (the router's). */
  readonly callsUsed: number;
  readonly context?: string;
  /** The route the router chose, kept with a heavy read so that the turn after the decision answers as the same route. */
  readonly route?: 'ask' | 'view';
  /** The turn after the analyst's decision on a heavy read: the earlier reads are made again, then the step is read (confirm) or left out (skip). */
  readonly resume?: ResumeState;
}

type Standing = BlocksAnswer | Extract<ToolAnswerOutcome, { kind: 'noDescription' | 'unsupported' }>;

const noDescriptionSchema = z.array(z.string()).optional();
const pointerSchema = z.enum(ASSISTANT_POINTERS).optional();
/** The fixed sentence of the pointer the model named, on an answer that stands: the model never writes it. */
const withPointer = (answer: BlocksAnswer, pointer: AssistantPointer | undefined): BlocksAnswer => (pointer === undefined ? answer : { ...answer, pointer: ASSISTANT_POINTER_SENTENCES[pointer] });
/** The input the model is offered for `answer`: the blocks are checked one by one in the call, so that an input that is not valid gets the tool's own fixed result and not a schema error. */
const answerSchema = z.object({ blocks: z.array(z.record(z.string(), z.unknown())).min(1), noDescription: noDescriptionSchema, pointer: pointerSchema });
/** The fixed result of an answer made while the elements on screen were never looked at and no read of the source gave an element. */
export const READ_VIEW_FIRST = 'Not judged: you have read no element yet, and the view holds the elements on screen. Call view, then call answer again.';
const NOT_VALID = 'The answer is not valid: give one to four blocks, each { kind: "sentences", sentences: [{ text, cites }] }, { kind: "list", label (optional, at most 40 characters), items: [{ text, cites }] } (one to twelve items) or, when a table was asked for, { kind: "table", columns, rows: [{ cells, cites }] }, within the bounds. Call answer again.';

/** What the model is told of the `answer` tool: the shapes of its blocks and their bounds; a table only when one was asked for. */
export const answerDescription = (tableAsked: boolean): string =>
  `Give the final answer as blocks, in the order you want them shown: { kind: "sentences", sentences: [{ text, cites }] } for short sentences, each with the keys of the elements it rests on in cites, { kind: "list", label, items: [{ text, cites }] } for a short list of one to twelve items cited the same way (the label is optional: \"Where it came from\", \"Details\", \"Notes\" or plain words of the lines you were given, at most 40 characters)${tableAsked ? `, and { kind: "table", columns, rows: [{ cells, cites }] } for the table that was asked for: one row for each element, with the row\'s own values in cells and the keys of the elements it rests on in cites. A column label is words of the property names and types in the lines, or of these words: ${OFFERED_LABEL_WORDS.join(', ')}. A table that answers which elements are connected to an element has a row for every connected element the lines you were given hold, in the order of the lines and never a sample you choose, up to 100 rows` : ''}. A list that answers which elements are connected to an element has an item for every connected element the lines you were given hold, in the order of the lines and never a sample you choose, as many as it may hold; the server says how many are not shown. At most four blocks. Call it once when you have what you need.`;

function paramsSchema(tool: Tool): z.ZodObject<z.ZodRawShape> {
  return z.strictObject(Object.fromEntries(tool.parameters.map((name) => [name, z.string().min(1)])));
}

const describeTool = (tool: Tool): string => `${tool.label === undefined ? tool.name : `${tool.label} (${tool.name})`}${tool.description === undefined ? '' : `: ${tool.description}`}. Values: ${tool.parameters.join(', ') || 'none'}.`;

export function agentSystemOf(instructions: string, questions: string | undefined): string {
  const rules = instructions.split(REPLY_FORMAT_HEADING)[0] ?? '';
  return `${rules}\n\n${questions === undefined ? '' : `# This source's questions\n\n${questions}\n\n`}# How you work\n\nYou are an investigator's assistant. You read only through the tools you were given, and every read goes through the gate. Read what you need, then call answer once. The words this, these, here and on screen mean the elements of the view: call view before you say which element a message means, what is or is not on screen, or that nothing is identified. You cannot change the canvas: for a message that asks to expand, add or draw something, read what it asks for with your tools, answer from what they return, and set the answer's pointer to canvas-expand (the server writes the sentence; never write it yourself). For a message that asks how many there are, read the degree preview of the element: its line states the relationship ends by the type at the other end, and all relationship ends, each with its quality; answer in plain words, for example \"<element title> has 169,756 relationship ends to <type name> (exact)\", keeping the figure and the quality as the line writes them, and cite both the element and the line, never a total no line states; the check removes any sentence that is not supported by the lines it cites. A message may ask for more than one thing, for example how many of one kind are in view and how many relationships an element has: answer every part, each in a sentence of its own. State a count as a number with its quality as the line that states it writes it; the number of element lines of one type in the view is a count you may state from the view itself. A relationship line may hold "${RELATIONSHIP_COUNT_LABEL}: <count>": the number of relationships of the source that the one line stands for, between its two ends. State that figure only when the message asks how many relationships there are, calling them relationships and keeping the quality as the line writes it. A part that no line supports, such as a count no line states, gets a sentence that says plainly that it is not yet retrieved, and that sentence cites the line that shows what is missing; a part is never left out. A sentence that says what the lines do not show cites the elements or the read line it speaks of, and only those. A sentence that says the view holds no relationship (or no element of some kind), or what the view does not show, cites the line c1, the coverage of the view: how many entities and relationships it shows and what is not yet retrieved; a sentence about what a read did not return cites that read's own line, and states only what that line says. Never cite a key only to keep a sentence: a sentence that cites nothing is removed, and that part goes unanswered. The view holds only the relationships drawn on the canvas (its Relationships lines): a question about who or what an element is connected to, in either direction, that those lines do not answer is answered by reading that element's neighbours with expand or linked-entities before you say it is not shown, and when it needs more reads than the steps allow, say plainly what was not read. When a question asks for the element with the largest, the latest or the first value among some others and also what it is connected to (for example: which of the elements has the largest value, and what is it connected to), find that element in the lines, then take the second step: read the neighbours of that element (expand or linked-entities) before you say the rest is not shown, within the steps allowed. Once that second step is read, say both in your answer: which element it is, as a ranking sentence (in the form given below when one read listed the elements ranked), and what the second read shows it is connected to. Never answer that the element cannot be named when the reads have given it and what it is connected to. When a limit stops that second read, still give the ranking sentence over the read that listed the elements, then write \"The connections of <element> were not read.\", citing that element and the line of that read. The line c1 never replaces a read: a question about who or what an element is connected to that the Relationships lines do not answer is answered by reading its neighbours, and a sentence that the view shows no relationship is no answer to it. A question about whether several elements share something at their other end (the same other end, group or value), however it is worded (they may be asked to share the other side, the same source or the same target), is never answered from the view alone. When there are more such elements than the steps allow, read a bounded sample within the steps (the neighbours of up to three elements, picked by a rule you state, such as the largest or the first listed; for example shared-attribute from one of them, with the type at its other end and the relationship to it, lists the elements that share that other end: say which of those are on screen), answer only for that sample: name the elements you read and state what each read returned in a sentence of its own, copying its figure, label and quality, and citing its read line (for example \"The read of the neighbours of X returned 2 matches (exact)\"); one read is anchored on one element and shows what that element has in common with others, not between every pair of the sample, and you say that none share only when complete reads show it, within the type and relationship you read, and say plainly what was not read and why, in words with no number you computed, citing the line c1 (\"the other elements were not read: one read each, more than this turn allows\"; a figure such as 22 that no line holds is removed by the check); never say \"not shown\" for what you did not read, and never generalise from the sample to the rest. State a figure of a line (a count, or what is not yet retrieved) exactly as that line writes it, with its label: copy \"≥ 1,000 not yet retrieved (lower bound)\" as written, never \"more than 1,000\". Say where a figure was counted, in the same sentence: a figure of an analysis is of the input it read (write \"in the input\"), a figure of a read is of that read (\"in the read\") or of what it has not yet retrieved (\"not yet retrieved\"); a count of the relationships between two elements is stated between the two it names (\"between A and B\"); never write such a figure as a total of the source, the graph or the data. A cycle's length is the cycle's own and needs no such words. When a sentence says how many, it cites every element it counts in that same sentence. A sentence that says all, each, every or "the ... on screen", or that compares (the latest, the largest, the most), cites every element it speaks of in that same sentence, as a count does; when only some are cited, say "some" or name them. A sentence that ranks (the largest, smallest, earliest or latest value of a property, or the most or the fewest of a named property) names the property once, makes one ranking assertion, cites every element of that type it ranks over, and writes a compound ranking as separate sentences. When one read listed some of the elements of a type and you rank among those only, write the sentence as "Among the <type name, plural> in the read, <element> has the largest <property>, <value>.": over one read only, citing every element that read listed and that read's line, with nothing after "in the read" that names the read; say which read it was by citing its line or in a separate sentence, and say nothing beyond that read. A question for the largest, smallest, latest or earliest among elements that no line holds yet is answered by reading them first, with an intent or expand of the element in view that lists them, then ranking within one read in that form. Such a ranking is among those the read listed: when a read is paged, filtered or a lower bound, never say or imply that it holds for all of them. Say that they cannot be ranked only when no read lists them and no step is left to read them. Name a link between two elements only when a relationship line you cite holds it: never write that an element is "for" or "of" another, or that one sent to or received from another, unless a cited relationship line says so. After answer, reply "${FINAL_TEXT}" and nothing else.`;
}

export const agentUserOf = (message: string, context: string | undefined): string => `${context === undefined ? '' : `${context}\n\n`}Question:\n${message}`;

/** What the model reads back from a read: `meaning` is the section of the type descriptions in play. */
export const readResultOf = (assembled: AssembledText, noteLines: readonly string[], meaning: string): string =>
  `Keys are renumbered after every read: cite only keys of the latest result.\n${assembled.text}${noteLines.length === 0 ? '' : `\n${noteLines.join('\n')}`}${meaning}`;

export const productToolSpecOf = (tool: Tool): Pick<AgentTool, 'name' | 'description' | 'schema'> => ({ name: tool.name, description: describeTool(tool), schema: paramsSchema(tool) });

export const answerToolSpecOf = (tableAsked: boolean): Pick<AgentTool, 'name' | 'description' | 'schema'> => ({ name: ANSWER_TOOL, description: answerDescription(tableAsked), schema: answerSchema });

/**
 * One assistant turn on deepagents: the model reads only through the tools of the registry, each run by the same gated step as before, and answers only through `answer`, whose sentences go through the product's checks.
 * The text the model writes outside `answer` is never shown. Undefined when the turn cannot start (no instructions, no model, no settings).
 */
export function createAgentTurn(options: AgentTurnOptions): (input: AgentTurnInput) => Promise<LoopOutcome | undefined> {
  const feedback = options.removalFeedback ?? plainFeedback;
  /** The loop itself; `track` tells, when the turn ends, which screenings it ran. */
  const run = async (input: AgentTurnInput, track: { ids: () => readonly string[] }): Promise<LoopOutcome | undefined> => {
    const { scope } = input;
    const instructions = options.instructions(scope.sourceId, scope.request.hiddenTypes?.(scope.sourceId)?.names);
    const modelRef = options.modelRef();
    // the page as it is now, a saved limit included: what bounds the rows of the turn
    const page = await scope.request.askRunner?.({ sourceId: scope.sourceId, mask: scope.mask }).pageInForce?.();
    const settings = options.settings(scope.sourceId, page);
    if (instructions === undefined || modelRef === undefined || settings === undefined) return undefined;
    let runId: string | undefined;
    const trace: ChatCallHook['trace'] = (call) => {
      const record = startModelCall({ modelRef, promptId: AGENT_PROMPT_ID, promptVersion: AGENT_PROMPT_VERSION, instructionsSha256: call.instructionsSha256, instructions: call.instructions, values: call.values, tools: call.tools });
      runId = record.runId;
      return {
        received: (answer) => {
          record.received({ status: 'ok', ...answer });
          noteModelAnswer({ model: answer.model, usage: answer.usage });
        },
        end: record.end,
      };
    };
    const model = await options.model(() => ({ action: AGENT_AUDIT_ACTION, actorId: scope.request.principalId, actorRole: scope.request.principalRole, traceId: scope.request.traceId, sourceId: scope.sourceId, ...(scope.investigationId === undefined ? {} : { investigationId: scope.investigationId }), ...(runId === undefined ? {} : { runId }) }), trace);
    if (model === undefined) return undefined;
    const registry = toolRegistryOf(scope, scope.viewElementKeys.length > 0);
    const readable = registry.tools.filter((tool) => tool.available);
    const reads: ReadDone[] = [];
    const entries: AssistantRead[] = [];
    let view: { readonly reading: SummaryReading; readonly assembled: AssembledText } | undefined;
    let standing: Standing | undefined;
    let ended: LoopOutcome | undefined;
    const control: AgentControl = { stop: false, calls: 0, extra: 0, answerOnly: false, answered: false };
    const signal = AbortSignal.any([scope.request.signal, input.deadline]);
    // the reads run under the turn's time as well as the request's cancel
    const readRequest = { ...scope.request, signal };
    shareSteps(scope.request, readRequest);
    const readScope: StepScope = { ...scope, request: readRequest };
    const ledger = options.durable === undefined ? undefined : createStepLedger({ request: scope.request, scope: { sourceId: scope.sourceId, ...(scope.investigationId === undefined ? {} : { investigationId: scope.investigationId }) }, durable: options.durable });
    const runStep = async (tool: Tool, values: Readonly<Record<string, string>>, stepOptions: StepOptions = {}): Promise<StepResult> => {
      if (ledger === undefined) return runToolStep({ tool, values }, readScope, stepOptions);
      const ran = await ledger.runProductStep({ tool: tool.name, kind: tool.kind, values }, async () => {
        const value = await runToolStep({ tool, values }, readScope, stepOptions);
        return { value, ...productOutcomeOf(value) };
      });
      return ran.value;
    };
    const callsNow = (): number => input.callsUsed + control.calls + control.extra;
    let steps = 0;
    let rows = 0;
    /** The rows a starter step read before a wait: the starter dispatch of the resumed turn begins at none, and its steps are never read again. */
    let carriedRows = 0;
    const starter = ledger === undefined || options.starter === undefined || options.durable === undefined ? undefined : createStarterTurn({ offer: options.starter, scope: readScope, request: scope.request, deadline: input.deadline, ledger, durable: options.durable, settings, product: () => ({ steps, rows: rows + carriedRows }), reserved: [...registry.tools.map((tool) => tool.name), ANSWER_TOOL], held: { refs: () => heldRefsOf(reads), viewKeys: () => (view === undefined ? [] : scope.viewElementKeys) } });
    // the starter steps count against the turn's steps and rows beside the product's, in either order
    const starterSpent = (): { readonly steps: number; readonly rows: number } => starter?.dispatch.counts() ?? { steps: 0, rows: 0 };
    const stepsUsed = (): number => steps + starterSpent().steps;
    const rowsUsed = (): number => rows + carriedRows + starterSpent().rows;
    let limited: AssistantLimit | undefined;
    let onLastCall = false;
    let askAnswer: Extract<AskAnswer, { answered: unknown }>['answered'] | undefined;
    let viewAsked = false;
    // the lines of notes and of a summary the application drafted are model-written context beside the elements, never a source of the checks
    const render = (): string => {
      const { assembled, noteLines } = assembleResults(reads, view?.assembled, typeNamesOf(scope.request, scope.sourceId), view === undefined ? undefined : viewCoverageOf(view.reading, typeNamesOf(scope.request, scope.sourceId)));
      const meaning = answerBasisOf({ reads, ...(view === undefined ? {} : { view }), scope, message: input.message })?.typeLines.section ?? '';
      return readResultOf(assembled, noteLines, meaning);
    };
    // the plain-words label of an intent travels with its read, for the card and the step line
    const put = (entry: AssistantRead): void => {
      const found = registry.find(entry.tool);
      const listed = entry.kind === 'intent' && found?.kind === 'intent' && found.label !== undefined ? { ...entry, label: found.label } : entry;
      entries.push(listed);
      stepsOf(scope.request).readDone(listed);
    };

    const done: PlanStep[] = [];
    const apply = (tool: Tool, values: Readonly<Record<string, string>>, step: StepResult, confirmed = false): string => {
      // values the person may not be told are kept in no read and no plan of the turn: such a step was refused, and is replayed as one with no values
      const told = toldValuesOf({ tool, values }, readScope);
      done.push({ tool: tool.name, values: told ?? {}, ...(confirmed ? { confirmed: true as const } : {}) });
      switch (step.status) {
        case 'view':
          view ??= { reading: step.reading, assembled: assembleText(step.reading) };
          put(readOfView(step.rows));
          return render();
        case 'no-view':
          put(readNotRead('view', 'view'));
          return 'The view is not available.';
        case 'answered':
          put(readOfAnswer(tool.kind === 'pattern' ? 'pattern' : 'intent', step.answer.patternName ?? tool.name, step.answer, subjectValuesOf({ tool, values: step.answer.entities }, readScope)));
          reads.push({ tool: tool.name, result: step.answer.result, ...(tool.label === undefined ? {} : { label: tool.label }) });
          if (tool.kind === 'intent') askAnswer = step.answer;
          return render();
        case 'refused':
          if (step.refused.cause === 'value-not-fit') {
            ended = { kind: 'misfit', refused: entries.length === 0 ? step.refused : afterReads(step.refused), reads: entries };
            control.stop = true;
            return 'The values did not fit; the turn ends.';
          }
          if (step.refused.cause !== 'nothing-found' || told === undefined) {
            put(readNotRead('intent', tool.name));
            return 'Not read.';
          }
          put(readOfNothing(tool.kind === 'pattern' ? 'pattern' : 'intent', tool.name, subjectValuesOf({ tool, values }, readScope)));
          reads.push({ tool: tool.name, ...(tool.label === undefined ? {} : { label: tool.label }) });
          return 'Nothing was found.';
        case 'heavy':
          done.pop();
          // nobody is asked to confirm a read whose subject they cannot be shown: it ends as one that did not run
          if (!subjectSeen(readScope.request, readScope.sourceId, intentOfTool(tool, readScope), values)) {
            steps += 1;
            put(readNotRead(tool.kind, tool.name));
            return 'Not read.';
          }
          ended = { kind: 'waiting', wait: { request: { tool, values }, answer: step.answer, told: subjectValuesOf({ tool, values }, readScope) }, steps: [...done], counters: { steps: Math.max(1, stepsUsed()), rows, spentSteps: stepsUsed(), spentRows: rowsUsed(), starterSteps: reads.filter((read) => read.starter !== undefined).length, starterRows: starterSpent().rows, calls: callsNow() }, reads: entries, fromView: input.route === 'view' };
          control.stop = true;
          return 'This read needs the analyst to confirm it; the turn waits.';
        case 'typology':
          put(readOfTypology(step.lines.length));
          reads.push({ tool: tool.name, typology: step.lines });
          return render();
        case 'ai-notes':
          put(readOfNotes(step.rows, step.notRead > 0));
          reads.push({ tool: tool.name, written: { sentences: step.sentences, notRead: step.notRead } });
          return render();
        case 'ai-summary':
          put(readOfSummary(step.rows));
          reads.push({ tool: tool.name, written: { sentences: step.sentences, notRead: 0 } });
          return render();
        case 'no-summary':
          put(readNotRead('ai-summary', 'ai-summary'));
          return 'The summary was not drafted.';
        case 'no-notes':
          put(readNotRead('ai-notes', 'ai-notes'));
          return 'The notes could not be read.';
        default: {
          const unreachable: never = step;
          return unreachable;
        }
      }
    };

    const source = scope.options.folder()?.source(scope.sourceId);
    const questions = source === undefined ? undefined : questionsOf(source, scope.request.hiddenTypes?.(scope.sourceId)).text;
    const system = agentSystemOf(instructions.text, questions);

    // the state before each read of the tool loop, in order: a request sent without its newest reads takes them back, so that the answer is judged against what the model holds
    const snapshots: { reads: number; entries: number; done: number; view: typeof view; askAnswer: typeof askAnswer; limited: AssistantLimit | undefined }[] = [];
    const takeBack = (kept: number, fitting = false): void => {
      const target = snapshots[kept];
      if (target === undefined) return;
      reads.length = target.reads;
      entries.length = target.entries;
      done.length = target.done;
      view = target.view;
      askAnswer = target.askAnswer;
      // what was read is taken back from the lines, never from the spend: the work was done and counts against every ceiling
      limited = target.limited;
      snapshots.length = kept;
      // a trim that fits the next request takes back what that request would have held; the immediate rollback of a read the model has not seen never touches what a request held
      if (fitting) {
        readsShown = readsShown.slice(0, Math.min(readsShown.length, reads.length));
        viewShown = view;
      }
    };
    /** Whether the answer comes before any element was looked at while the view holds some: refused once, when a read and an answer after it still fit. Notes, a summary and a typology are no read of the source. */
    const mustReadViewFirst = (): boolean =>
      readable.some((tool) => tool.kind === 'view') &&
      !done.some((step) => registry.find(step.tool)?.kind === 'view') &&
      !reads.some((read) => (read.result !== undefined || read.starter !== undefined) && assembleResults([read]).assembled.keys.size > 0) &&
      limited === undefined &&
      stepsUsed() < settings.maxSteps &&
      (settings.rowsAllowed === undefined || rowsUsed() < settings.rowsAllowed) &&
      settings.maxCalls - input.callsUsed - control.calls - control.extra >= 2;
    /** What each read of the turn returned to the model: with the message and its context, everything of the source and the person that the model holds. */
    const readResults: string[] = [];
    /** The element keys of the result the model last saw, taken as each request is made: the keys of a reply's calls name what the model read, even when an earlier call of the same reply renumbered them. */
    let shownTokens: AssembledText['keys'] = new Map();
    /** The reads and the view the model's latest request held: an answer is judged against them, never against a result a call of the same reply made after that request, which the model has not seen. */
    let readsShown: readonly ReadDone[] = [];
    let viewShown: typeof view;
    const judgedView = (): typeof view => viewShown;
    const judgedReads = (): readonly ReadDone[] => readsShown;
    const keysShown = (): AssembledText['keys'] => assembleResults(reads, view?.assembled, typeNamesOf(scope.request, scope.sourceId), view === undefined ? undefined : viewCoverageOf(view.reading, typeNamesOf(scope.request, scope.sourceId))).assembled.keys;
    const offered = screeningOfferOf({ options: options.screening, page, policyVersion: options.screening === undefined ? undefined : await sourceVersionNow(scope.request, scope.sourceId), scope: readScope, ledger, durable: options.durable, signal, deadline: input.deadline, reserved: [...registry.tools.map((tool) => tool.name), ANSWER_TOOL], stepsTaken: () => stepsUsed(), maxSteps: settings.maxSteps, tokens: () => shownTokens });
    track.ids = () => [...(input.resume?.screenings ?? []), ...(offered?.releasedIds() ?? [])];
    const tools: AgentTool[] = readable.map((tool) => ({
      ...productToolSpecOf(tool),
      run: async (args) => {
        snapshots.push({ reads: reads.length, entries: entries.length, done: done.length, view, askAnswer, limited });
        if (stepsUsed() >= settings.maxSteps) limited ??= 'steps';
        else if (settings.rowsAllowed !== undefined && rowsUsed() >= settings.rowsAllowed) limited ??= 'rows';
        if (limited !== undefined) {
          control.answerOnly = true;
          await ledger?.refuseProductStep({ tool: tool.name, kind: tool.kind, ceiling: limited });
          return LIMIT_TEXT;
        }
        const values = Object.fromEntries(Object.entries(args).map(([key, value]) => [key, String(value)]));
        const summarizing = tool.kind === 'ai-summary';
        const budget = settings.maxCalls - input.callsUsed - control.calls - control.extra - 1;
        if (summarizing && budget < 1) {
          limited ??= 'calls';
          control.answerOnly = true;
          await ledger?.refuseProductStep({ tool: tool.name, kind: tool.kind, ceiling: 'calls' });
          return LIMIT_TEXT;
        }
        const step = await runStep(tool, values, summarizing ? { ...(view === undefined ? {} : { viewReading: view.reading }), callsBudget: budget, deadline: input.deadline } : {});
        if (step.status === 'ai-summary' || step.status === 'no-summary') control.extra += step.calls;
        if (step.status !== 'heavy') steps += 1;
        if ('rows' in step) rows += step.rows;
        const text = apply(tool, values, step);
        if (estimateTokens(system, text) > settings.maxInputTokens) {
          // the result does not go to the model, so the read is taken back as if it had not been made: the answer is judged against the lines the model holds
          takeBack(snapshots.length - 1);
          limited ??= 'input';
          control.answerOnly = true;
          return LIMIT_TEXT;
        }
        notePropertyValuesSent(assembleResults(reads, view?.assembled, typeNamesOf(scope.request, scope.sourceId), view === undefined ? undefined : viewCoverageOf(view.reading, typeNamesOf(scope.request, scope.sourceId))).assembled.carriesPropertyValues);
        readResults.push(text);
        return text;
      },
    }));
    if (offered !== undefined) {
      // screening runs through the host dispatch, which writes the event of its step and keeps its result from the person until that event is stored; the model reads a fixed sentence and an ID, so nothing of it joins the reads
      tools.push({
        ...offered.tool,
        run: async (args, toolRequest, loopControl) => {
          snapshots.push({ reads: reads.length, entries: entries.length, done: done.length, view, askAnswer, limited });
          const before = offered.steps();
          await scope.request.confirmPerson?.();
          const text = await offered.tool.run(args, toolRequest, loopControl);
          steps += offered.steps() - before;
          if (offered.reached() === 'steps' || offered.reached() === 'run-steps') limited ??= 'steps';
          readResults.push(text);
          return text;
        },
      });
    }
    // each starter step runs through the starter dispatch, which refuses, counts and writes its one event; the snapshot lets a trim take the read back, while its step still counts
    const starterKinds = new Map((starter?.offered ?? []).map((offered) => [offered.agent.name, offered.kind] as const));
    for (const { agent } of starter?.offered ?? []) {
      const byKeys = agent.name === KEYED_ELEMENTS_TOOL;
      tools.push({
        ...agent,
        ...(byKeys ? { description: KEYED_ELEMENTS_DESCRIPTION, schema: keyedElementsSchema(starter?.maxKeys ?? 25) } : {}),
        run: async (args, toolRequest, control) => {
          snapshots.push({ reads: reads.length, entries: entries.length, done: done.length, view, askAnswer, limited });
          // the model names elements by the keys of the latest lines; the references the keys stand for are the turn's, never the model's
          const keyed = byKeys ? elementsOfKeys(args.keys, shownTokens) : undefined;
          const named = keyed === undefined ? toolRequest : { ...toolRequest, args: keyed.args };
          const unreadable = keyed === undefined || keyed.unreadable === 0 ? [] : [`${keyed.unreadable} of the keys name a derived relationship, which this tool does not read: not read.`];
          const stepsBefore = starterSpent().steps;
          await scope.request.confirmPerson?.();
          const ran = await starter?.dispatch.run(named, control);
          if (ran === undefined) return LIMIT_TEXT;
          // a step the dispatch ran counts in the closed audit and the saved thread as any step does
          if (starterSpent().steps > stepsBefore) noteStep();
          // the ceiling the dispatch says refused the call, or kept the rest of the turn for the answer when the call ran, ends the reading as a refused product read does
          if (ran.ceiling === 'steps' || ran.ceiling === 'run-steps') limited ??= 'steps';
          else if (ran.ceiling === 'rows' || ran.ceiling === 'run-rows') limited ??= 'rows';
          // the result is read into the product's terms and the model is given lines of keys: never the result's own text, which holds no key the check knows
          const [resultText = '', ...ranNotes] = ran.text.split('\n');
          const notes = [...ranNotes, ...unreadable];
          const analysis = starterKinds.get(agent.name) === 'analysis';
          const maskedBy = (await scope.request.policyMasks?.()) === true ? 'policy' : 'request';
          const read: StarterRead | undefined = analysis ? analysisReadOf(agent.name, resultText, ranNotes) : starterReadOf(resultText, maskedBy);
          let text: string;
          // the dispatch's own sentence for a call it refused before any read is given as it is; the sentence of a result that gave no element (or no finding) is the product's, followed by the step's own sentences
          if (read === undefined) text = ran.outcome === 'over-ceiling' || ran.outcome === 'invalid-arguments' || ran.outcome === 'not-offered' ? ran.text : `${analysis ? analysisSentenceOf(resultText, ran.outcome) : starterSentenceOf(resultText)}${notes.length === 0 ? '' : `\n${notes.join('\n')}`}`;
          else {
            reads.push({ tool: agent.name, label: STARTER_LABELS[agent.name] ?? agent.name, starter: read });
            text = `${render()}${notes.length === 0 ? '' : `\n${notes.join('\n')}`}`;
          }
          if (estimateTokens(system, text) > settings.maxInputTokens) {
            takeBack(snapshots.length - 1);
            limited ??= 'input';
            control.answerOnly = true;
            return LIMIT_TEXT;
          }
          // the record of the read goes out once it is kept: a read the size check takes back is never recorded as made
          if (read !== undefined) put({ tool: agent.name, kind: 'starter', read: true, rows: read.kind === 'analysis' ? read.findings.length : read.listed.size, quality: 'exact', partial: read.partial });
          if (read !== undefined) notePropertyValuesSent(assembleResults(reads, view?.assembled, typeNamesOf(scope.request, scope.sourceId), view === undefined ? undefined : viewCoverageOf(view.reading, typeNamesOf(scope.request, scope.sourceId))).assembled.carriesPropertyValues);
          readResults.push(text);
          return text;
        },
      });
    }
    const refuse = (reply: string): AnswerCheck<string> => ({ accepted: false, reply });
    /**
     * A check that could not run is the service failing, as on the view route: the turn ends at once as failed, the model is never called again and never told. A check that judged and removed is not this; it is told to the model. The turn's own deadline or a cancel that stopped the check keeps its own ending.
     */
    const checkCouldNotRun = (reason: CheckRefusedReason): AnswerCheck<string> => {
      noteCheckRefused(reason, 'tool');
      if (!input.deadline.aborted && !scope.request.signal.aborted) {
        // an answer an earlier check kept still stands: a later failure of the service never takes it away
        if (standing === undefined) ended = { kind: 'failed', why: 'service' };
        control.stop = true;
      }
      return refuse(NOT_CHECKED);
    };
    /** Accepts an answer only when the checks kept all of it: nothing removed, left out, cut or relabelled, and no verdict wording. */
    const judgeAnswer = async (args: Readonly<Record<string, unknown>>): Promise<AnswerCheck<string>> => {
      if (!viewAsked && mustReadViewFirst()) {
        viewAsked = true;
        return refuse(READ_VIEW_FIRST);
      }
      stepsOf(scope.request).answering();
      // an answer written on the last call the turn allows, where no read was offered: said so in a fixed sentence, whether the model was done or not
      const isLast = control.calls + control.extra + input.callsUsed >= settings.maxCalls;
      const basis = answerBasisOf({ reads: judgedReads(), ...(judgedView() === undefined ? {} : { view: judgedView() as NonNullable<typeof view> }), scope, message: input.message });
      if (basis === undefined) return refuse(NOT_ANSWERED);
      const parsed = answerSchema.safeParse(args);
      const inputs = parsed.success ? parseBlocksInput(parsed.data.blocks, scope.form === 'table') : undefined;
      if (!parsed.success || inputs === undefined) return refuse(NOT_VALID);
      const named = parsed.data.noDescription === undefined ? undefined : undescribedNamesOf(parsed.data.noDescription, basis.typeLines);
      const judgedBlocks: JudgedBlock[] = [];
      let other: Extract<ToolAnswerOutcome, { kind: 'noDescription' | 'unsupported' }> | undefined;
      let kept = 0;
      let keptSentences = 0;
      let keptItems = 0;
      let listDropped = 0;
      let keptRows = 0;
      let removed = 0;
      let verdictFound = false;
      let droppedWithTable = 0;
      const citesAdded = new Map<string, number>();
      const labelNotes: string[] = [];
      const rejected: RejectedSentence[] = [];
      for (const block of inputs) {
        if (block.kind === 'table') {
          // a row that cites a relationship cites its ends too, so that a cell naming an end is judged against that end and the person sees it
          const wider = withEndsCited(block.draft.rows, basis.assembled);
          const draft = { ...block.draft, rows: wider.rows };
          for (const [row, count] of wider.added) citesAdded.set(JSON.stringify([row.cells, row.cites]), count);
          const labelNote = refusedLabelNote(draft.columns, basis.checkedText.text, [user, ...readResults]);
          if (labelNote !== undefined) labelNotes.push(labelNote);
          const judgedRows = await judgeTableRows({ rows: draft.rows.map(rowSentenceOf), columns: draft.columns, checks: options.checks, judge: judgeCheck, text: basis.checkedText, timeoutMs: settings.timeoutMs, signal, drop: (row) => row.cites.some((key) => !basis.assembled.keys.has(key)) });
          if ('refused' in judgedRows) return checkCouldNotRun(judgedRows.refused);
          kept += judgedRows.kept.length;
          keptRows += judgedRows.kept.length;
          rejected.push(...judgedRows.rejected);
          removed += judgedRows.removed + draft.uncited;
          verdictFound ||= judgedRows.verdictFound;
          const tabled = outcomeOfDraft({ drafted: { status: 'drafted', table: draft, sentences: plainSentences(judgedRows.kept), removed: judgedRows.removed, calls: 0, verdictFound: judgedRows.verdictFound, model: modelRef, ...(named === undefined ? {} : { noDescription: noDescriptionSentence(named) }) }, basis, input: { reads: judgedReads(), scope }, modelRef, keptRows: judgedRows.positions, lastNames: named });
          if (tabled.kind === 'sentences' || tabled.kind === 'table') judgedBlocks.push(tabled);
          else {
            // a table with no row left is left out, and its rows are counted with those of the table that is shown
            droppedWithTable += draft.rows.length + draft.uncited;
            other ??= tabled.kind === 'noDescription' || tabled.kind === 'unsupported' ? tabled : undefined;
          }
          continue;
        }
        const texts = block.kind === 'list' ? block.items : block.sentences;
        const checked = judgedWithCuts(await options.checks.run(judgeCheck, { sentences: withElementsOfNotes(texts, basis.noteElements), text: basis.checkedText }, { timeoutMs: settings.timeoutMs, signal }), basis.checkedText);
        if (checked.status === 'refused') return checkCouldNotRun(checked.reason);
        const judged = checked.value;
        kept += judged.kept.length;
        if (block.kind === 'list') {
          keptItems += judged.kept.length;
          listDropped += judged.removed;
        } else keptSentences += judged.kept.length;
        rejected.push(...judged.rejected);
        removed += judged.removed;
        verdictFound ||= judged.verdictFound;
        const outcome = outcomeOfDraft({ drafted: { status: 'drafted', sentences: plainSentences(judged.kept), removed: judged.removed, calls: 0, verdictFound: judged.verdictFound, model: modelRef, ...(named === undefined ? {} : { noDescription: noDescriptionSentence(named) }) }, basis, input: { reads: judgedReads(), scope }, modelRef, keptRows: [], lastNames: named });
        if (outcome.kind === 'sentences' && block.kind === 'list') judgedBlocks.push({ ...outcome, list: true, ...(block.label === undefined ? {} : { label: block.label }) });
        else if (outcome.kind === 'sentences' || outcome.kind === 'table') judgedBlocks.push(outcome);
        else other ??= outcome.kind === 'noDescription' || outcome.kind === 'unsupported' ? outcome : undefined;
      }
      const combined = verdictFound ? undefined : combineOutcomes(judgedBlocks, basis, droppedWithTable);
      if (combined !== undefined) {
        standing = withPointer(combined, parsed.data.pointer);
        onLastCall = isLast;
        const tableCitesAdded = combined.blocks.flatMap((block) => (block.kind === 'table' ? block.table.rows : [])).reduce((sum, row) => sum + (citesAdded.get(JSON.stringify([row.cells, row.cites])) ?? 0), 0);
        noteTurn({ tableRowsLeftOut: combined.blocks.some((block) => block.kind === 'table') ? 0 : droppedWithTable, listItemsDropped: listDropped + combined.itemsCut, tableCitesAdded });
      }
      else standing ??= other;
      // an answer the checks accepted whole ends the run: the model has nothing more to say that is shown, so no call acknowledges it
      const whole = combined !== undefined && removed === 0 && combined.leftOut === 0 && combined.itemsCut === 0 && combined.labelsRemoved === 0 && !verdictFound;
      const cutItems = combined?.itemsCut ?? 0;
      const told = feedback({ kept: kept - cutItems, removed: removed + (combined?.leftOut ?? 0) + (combined?.itemsCut ?? 0) + (combined?.labelsRemoved ?? 0), verdictFound, rejected, form: formOf(inputs), keptOf: { sentences: keptSentences, items: keptItems - cutItems, rows: keptRows }, ...((combined?.labelsRemoved ?? 0) > 0 ? { labelRemoved: true } : {}) });
      const reply = [told, ...new Set(labelNotes)].join('\n');
      return whole ? { accepted: true, value: reply } : refuse(reply);
    };
    // the library's tool holds the first accepted answer and ends the loop; the model reads the sentence told above, never the library's own
    const checked = createCheckedAnswer(judgeAnswer);
    tools.push({
      ...answerToolSpecOf(scope.form === 'table'),
      run: async (_args, request, shared) => {
        const text = await checked.handle(request, shared);
        return text === ACCEPTED_TEXT ? (checked.value() ?? text) : text;
      },
    });

    const earlier: string[] = [];
    if (input.resume !== undefined) {
      const { resume } = input;
      // a first read that was heavy left no step behind: the plan holds one at least
      // what the turn spent before the wait, a starter step's share included: the replay of the earlier reads adds nothing to it, and a starter step is never replayed
      steps = resume.counters.spentSteps ?? (resume.steps.length === 0 ? 0 : resume.counters.steps);
      carriedRows = resume.counters.spentSteps === undefined ? resume.counters.starterRows ?? 0 : 0;
      // the earlier reads are made again through the gate, as of now: their results were never kept
      noteReplaying(true);
      // a read of a starter tool is never kept in the plan or made again: what it returned before the wait cannot be cited, and the tool may be called again
      if (starter !== undefined && (resume.counters.starterSteps ?? 0) > 0) earlier.push(`${starter.offered.map((offered) => offered.agent.name).join(', ')}: not read again after the wait; call ${starter.offered.length === 1 ? 'it' : 'them'} again if needed, and nothing an earlier read returned can be cited`);
      try {
        for (const before of resume.steps) {
          if (scope.request.signal.aborted) throw new Error('the request was cancelled');
          if (input.deadline.aborted) return { kind: 'limit', limit: 'time', reads: entries };
          const tool = registry.find(before.tool);
          if (tool === undefined || !tool.available) {
            await ledger?.refuseUnofferedProductStep();
            put(readNotRead(tool?.kind ?? 'intent', before.tool));
            earlier.push(`${before.tool}: not read, it is not available now`);
            continue;
          }
          if (tool.kind === 'ai-summary') {
            // a summary costs model calls and may differ: it is not drafted again after a wait
            put(readNotRead('ai-summary', 'ai-summary'));
            earlier.push('ai-summary: not read, it is not drafted again after a wait');
            continue;
          }
          const replayed = await runStep(tool, before.values, { continuing: before.confirmed === true });
          if (replayed.status === 'heavy') {
            // a read that has grown past what Ask reads at once since it was read: it is not read, and a decision never leads to another
            put(readNotRead(tool.kind, tool.name));
            earlier.push(`${tool.name}: not read, it is larger than one read now`);
            done.push({ tool: tool.name, values: before.values });
            continue;
          }
          if ('rows' in replayed) rows += replayed.rows;
          apply(tool, before.values, replayed, before.confirmed === true);
          if (ended !== undefined) return ended;
        }
      } finally {
        noteReplaying(false);
      }
      // the rows spent before the wait count whatever the replay returned now: a smaller replay never gives rows back
      if (resume.counters.spentRows !== undefined) carriedRows = Math.max(0, resume.counters.spentRows - rows);
      const waited = registry.find(resume.wait.tool);
      if (waited === undefined || !waited.available) {
        await ledger?.refuseUnofferedProductStep();
        put(readNotRead(waited?.kind ?? 'intent', resume.wait.tool));
        earlier.push(`${resume.wait.tool}: not read, it is not available now`);
      } else if (resume.decision === 'skip') {
        put(readNotRead(waited.kind, resume.wait.tool));
        earlier.push(`${resume.wait.tool}: skipped by the analyst`);
      } else {
        // every limit is checked again before the heavy step is read: a decision never lifts one
        if (input.deadline.aborted) return { kind: 'limit', limit: 'time', reads: entries };
        if (input.callsUsed + control.calls + 1 >= settings.maxCalls) return { kind: 'limit', limit: 'calls', reads: entries };
        if (estimateTokens(system, `Question:\n${input.message}\n\nResults so far:\n${render()}`) > settings.maxInputTokens) return { kind: 'limit', limit: 'input', reads: entries };
        if (stepsUsed() >= settings.maxSteps || (settings.rowsAllowed !== undefined && rowsUsed() >= settings.rowsAllowed)) {
          limited = stepsUsed() >= settings.maxSteps ? 'steps' : 'rows';
          control.answerOnly = true;
          await ledger?.refuseProductStep({ tool: waited.name, kind: waited.kind, ceiling: limited });
          earlier.push(`${waited.name}: not read, the turn has reached its limit`);
          put(readNotRead(waited.kind, waited.name));
        } else {
          const confirmed = await runStep(waited, resume.wait.values, { continuing: true });
          steps += 1;
          if ('rows' in confirmed) rows += confirmed.rows;
          apply(waited, resume.wait.values, confirmed, true);
          if (ended !== undefined) return ended;
        }
      }
    }
    const user = `${agentUserOf(input.message, input.context)}${input.resume === undefined ? '' : `\n\nResults so far (the analyst has decided on the step that waited):\n${render()}${earlier.map((line) => `\n${line}`).join('')}`}`;
    if (estimateTokens(system, user) > settings.maxInputTokens) return { kind: 'limit', limit: 'input', reads: entries };
    const allowedCalls = settings.maxCalls - input.callsUsed;
    if (allowedCalls < 1) return { kind: 'limit', limit: 'calls', reads: entries };
    const beforeCall = (request: { readonly system: string; readonly messages: readonly string[]; readonly tools: string }): boolean => {
      if (estimateTokens(request.system, `${request.messages.join('\n')}\n${request.tools}`) > settings.maxInputTokens) return false;
      // only a request that is sent holds what it holds: a refused one is retried without its newest reads
      shownTokens = new Map(keysShown());
      readsShown = [...reads];
      viewShown = view;
      return true;
    };
    try {
      const beforeModelCall = (): Promise<void> => checkTurnAccess(scope.request);
      const ran = await runAgent({ model, system, user, tools, control, maxCalls: allowedCalls, finalTool: ANSWER_TOOL, signal, beforeCall, beforeModelCall, onTrim: (kept) => takeBack(kept, true), ...(ledger === undefined ? {} : { onRefused: (refusal) => ledger.recordRefusal(refusal, { finalTool: ANSWER_TOOL, kindOf: (name) => registry.find(name)?.kind ?? starterKinds.get(name) ?? (offered !== undefined && name === offered.tool.name ? 'screening' : undefined), keptBy: () => limited }) }) });
      options.onRun?.(ran);
      if (ran.stubbed > 0) noteTurn({ resultsStubbed: ran.stubbed });
      if (ran.refused || ran.trimmed) limited ??= 'input';
      // an answer is marked with the call limit only when the limit cut the reading short; one given on the last call with no read wanted is not
      else if (ran.reserveRefused) limited ??= 'calls';
    } catch (error) {
      if (isAuditUnavailableError(error) || (error instanceof Error && 'code' in error && error.code === 'AUDIT_UNAVAILABLE')) throw error;
      else if (scope.request.signal.aborted) throw new Error('the request was cancelled');
      else if (input.deadline.aborted) {
        rethrowRulesFailure(error);
        // the loop ends on its time without waiting for a look still being made, so the person is looked at again: a refusal of their access comes before the limit
        await scope.request.confirmPerson?.().catch((lost: unknown) => {
          rethrowRulesFailure(lost);
          if (isAccessRefusal(lost)) throw lost;
        });
        return { kind: 'limit', limit: 'time', reads: entries };
      }
      // a model call that fails after an answer stands (the one that only acknowledges it) never takes the answer away
      else if (!(error instanceof AuditedModelFailure)) throw error;
      else if (standing === undefined) return { kind: 'failed', why: failureOf(error.code) };
    }
    const modelCalls = control.calls + control.extra;
    if (ended !== undefined) return ended;
    const found = standing;
    const stoppedAt = limited === undefined ? {} : { stoppedAt: limited };
    const lastCall = onLastCall && limited === undefined ? { lastCallNote: ASSISTANT_LAST_CALL_SENTENCE } : {};
    if (found !== undefined && 'blocks' in found) return { kind: 'blocks', answer: { ...found, ...lastCall }, steps: Math.max(1, stepsUsed()), calls: input.callsUsed + modelCalls, reads: entries, ...stoppedAt, ...(askAnswer === undefined ? {} : { askAnswer }) };
    if (found?.kind === 'noDescription') return { kind: 'no-description', sentence: found.sentence, names: found.names, calls: input.callsUsed + modelCalls };
    if (found?.kind === 'unsupported') return { kind: 'unsupported' };
    if (limited !== undefined) return { kind: 'limit', limit: limited, reads: entries };
    if (input.deadline.aborted) return { kind: 'limit', limit: 'time', reads: entries };
    if (modelCalls >= allowedCalls) return { kind: 'limit', limit: 'calls', reads: entries };
    return { kind: 'unsupported' };
  };
  return async (input) => {
    const track = { ids: (): readonly string[] => input.resume?.screenings ?? [] };
    const outcome = await run(input, track);
    return outcome === undefined ? undefined : withScreenings(outcome, track.ids());
  };
}

/** Every screening the turn ran, in the outcomes that answer or wait: the turn points to each, so that an answer never rests on one that cannot be reached. */
function withScreenings(outcome: LoopOutcome, ids: readonly string[]): LoopOutcome {
  if (ids.length === 0) return outcome;
  return outcome.kind === 'failed' ? outcome : outcome.kind === 'finished' || outcome.kind === 'waiting' || outcome.kind === 'blocks' || outcome.kind === 'misfit' || outcome.kind === 'limit' || outcome.kind === 'no-description' || outcome.kind === 'unsupported' || outcome.kind === 'ended' ? { ...outcome, screenings: ids } : outcome;
}
