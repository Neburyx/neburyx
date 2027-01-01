import { THREAD_RETENTION_KEY, threadRetentionValueSchema } from './thread-retention.js';
import { AUDIT_RETENTION_KEY, auditRetentionValueSchema } from './audit-retention.js';
import { adminLimitChangeSchema, adminLimitKeys } from './admin-limits.js';
import { SETTING_KEYS } from './admin-settings.js';
import { linkOutcomeSchema, type LinkOutcome } from './links.js';
import type { Socket } from 'node:net';
import { z } from 'zod';
import { DELETED_RETENTION_KEY, EXPORT_RETENTION_KEY, dayRetentionValueSchema } from './day-retention.js';
import { ASK_INTENT_NAME } from './ask-folder.js';
import { ASK_TEMPLATE_IDS, ASK_REFUSAL_CAUSES, ASK_VALUE_NOT_FIT_KINDS, SAVED_PATTERN_TEMPLATE_ID } from './ask.js';
import { FILE_QUERY_REASONS, ERROR_CODES } from './error-codes.js';
import { EXPORT_REQUEST_FORMATS } from './exports.js';
import { LOOKUP_DISPATCH_STATES, LOOKUP_OUTCOMES, LOOKUP_UNAVAILABLE_CODES } from './lookup-destinations.js';
import { roleSchema } from './me.js';
import { TABLE_TABS, type TableTab } from './table-csv.js';
import { AI_CONNECTION_OUTCOMES } from './admin-ai-data.js';

/** The id the system principal and the system actor of an event are stored under. */
export const SYSTEM_ACTOR_ID = '00000000-0000-4000-8000-000000000000';

export const ANONYMOUS_ACTOR_ID = '00000000-0000-4000-8000-000000000001';

/** How long a connection of the application may sit idle inside a transaction before the database ends it, so an abandoned transaction cannot hold the shared lock of the audit append and stall sealing. Hypothesis, not a decided value. */
export const IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

export const AUDIT_RESULTS = ['success', 'denied', 'partial', 'refused', 'failed'] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];

declare const wholeNumber: unique symbol;
/** A count of tokens: a whole number that is not negative, which only `tokenCount` and `isTokenCount` make, so a literal such as `1.5` is a type error. */
export type TokenCount = number & { readonly [wholeNumber]: true };

export function isTokenCount(value: number): value is TokenCount {
  return Number.isSafeInteger(value) && value >= 0;
}

export function tokenCount(value: number): TokenCount {
  if (!isTokenCount(value)) throw new RangeError('a token count is a whole number that is not negative');
  return value;
}

const tokenCountSchema = z.custom<TokenCount>((value) => typeof value === 'number' && isTokenCount(value));

/** What a model call leaves in the audit event: a model reference, a prompt id and version, the SHA-256 of the fixed instructions of the prompt, and token counts; never a prompt, a summary or a value. */
export interface AiAuditDetail {
  readonly modelRef: string;
  readonly promptId: string;
  readonly promptVersion: string;
  /** The SHA-256, as 64 lower-case hexadecimal digits, of the fixed instructions of the prompt (of nothing when it has none), never of the values that follow them: a hash of text that holds a value could be confirmed by guessing the value. */
  readonly promptSha256: string;
  /** The record of the case summary this call belongs to; absent for Ask. */
  readonly runId?: string;
  /** The saved patterns the call offered: how many, and the SHA-256 of the text that was sent; absent when none was offered. */
  readonly patternCatalog?: { readonly count: number; readonly sha256: string };
  /** The input tokens after the last cache breakpoint, as the provider states them; with caching, the total input is this plus the two cache counts. */
  readonly tokensIn: TokenCount | 'unknown';
  readonly tokensOut: TokenCount | 'unknown';
  /** The input tokens the call read from the provider's prompt cache; absent on an event written before caching existed. */
  readonly cacheReadTokens?: TokenCount | 'unknown';
  /** The input tokens the call wrote to the provider's prompt cache; absent on an event written before caching existed. */
  readonly cacheWriteTokens?: TokenCount | 'unknown';
  /** On a failed call: the class of the error the provider's client threw and its code or HTTP status, as short codes; never a message, a value or a key. */
  readonly failure?: { readonly errorClass: string; readonly errorCode?: string; readonly errorType?: string };
}

const tokensSchema = z.union([tokenCountSchema, z.literal('unknown')]);
/** A model reference, a prompt id or a prompt version: a short code with no space, so a prompt or a summary cannot be carried in it. The length is a working limit, not taken from a source. */
const MAX_LABEL_LENGTH = 200;
const label = z.string().min(1).max(MAX_LABEL_LENGTH).regex(/^[A-Za-z0-9._:/-]+$/);
/** Whether an audit event can carry this name. */
export const isAuditLabel = (value: string): boolean => label.safeParse(value).success;
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

export const aiAuditDetailSchema = z.strictObject({
  modelRef: label,
  promptId: label,
  promptVersion: label,
  promptSha256: sha256Hex,
  /** The record of the case summary this call belongs to; absent for Ask. */
  runId: z.uuid().optional(),
  /** The saved patterns the call offered: how many, and the SHA-256 of the text that was sent, which holds structure and keys only. Absent when no pattern was offered. */
  patternCatalog: z.strictObject({ count: z.number().int().min(1), sha256: sha256Hex }).optional(),
  tokensIn: tokensSchema,
  tokensOut: tokensSchema,
  cacheReadTokens: tokensSchema.optional(),
  cacheWriteTokens: tokensSchema.optional(),
  failure: z.strictObject({ errorClass: label, errorCode: label.optional(), errorType: label.optional() }).optional(),
});

export function parseAiAuditDetail(value: unknown): AiAuditDetail {
  return aiAuditDetailSchema.parse(value);
}

const wholeCount = z.number().int().nonnegative();

/**
 * What a question of Ask leaves in the audit event: the intent, whether it was a template or a file query, the outcome or the cause of a refusal, the template, the SHA-256 of the file query's text, a keyed hash of the
 * parameters and the number of elements the result listed; never a value, a question or a sentence. The parameters' hash is an HMAC made with the signing capability of the application over the canonical text
 * `['ask-run-params', 1, intent, entities]`, so a short value cannot be confirmed by guessing; the key is the application's.
 */
const ASK_RUN_CAUSES = [...ASK_REFUSAL_CAUSES, 'continue-invalid', 'read-access-changed', ...FILE_QUERY_REASONS, ...ERROR_CODES.map((code) => code.toLowerCase().replace(/_/g, '-'))] as [string, ...string[]];

export const askRunAuditDetailSchema = z.strictObject({
  intent: label.optional(),
  kind: z.enum(['template', 'query']),
  outcome: z.enum(['complete', 'partial', 'refused', 'failed']),
  cause: z.enum(ASK_RUN_CAUSES).optional(),
  /** For the cause `value-not-fit`: how the value failed (another type, not found, hidden), never the value. */
  valueKind: z.enum(ASK_VALUE_NOT_FIT_KINDS).optional(),
  templateId: z.enum([...ASK_TEMPLATE_IDS, SAVED_PATTERN_TEMPLATE_ID]).optional(),
  querySha256: sha256Hex.optional(),
  paramsHash: sha256Hex.optional(),
  rowCount: wholeCount.optional(),
  /** The id and version of the saved pattern a run of the intent `saved-pattern` ran; its name is never recorded. */
  patternId: z.uuid().optional(),
  patternVersion: z.number().int().min(1).optional(),
  /** The record of the assistant turn this question was part of; absent for a question of Ask. */
  runId: z.uuid().optional(),
  /** That this read was made again to carry on a turn after the analyst's decision, not asked for by the person: the record of the decision's turn is the `runId`. */
  replay: z.literal(true).optional(),
});

export type AskRunAuditDetail = z.infer<typeof askRunAuditDetailSchema>;

/** How a click of the case summary ended, as the closing audit event records it. */
export const CASE_SUMMARY_OUTCOMES = ['ok', 'tooLarge', 'timeLimit', 'unavailable', 'format', 'timeout', 'unreachable', 'rate-limited', 'refused', 'truncated', 'rejected', 'provider-error', 'bad-reply', 'read-failed', 'error', 'cancelled', 'partial', 'unsupported', 'access-changed'] as const;

/**
 * What a click of the case summary leaves in its closing audit event: how many elements the request named, a keyed hash of their references (so one request is told from another without holding a reference), the
 * calls made, the model and prompt that were used, and how it ended; never an instruction, the text sent, a reply or an element.
 */
/** What a capture of an evidence pack left: the pack, its hash, how many elements it holds and its size; never a value, a name or a path. */
const evidencePackAuditDetailSchema = z.strictObject({ packId: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/), nodes: wholeCount, edges: wholeCount, sizeBytes: wholeCount });

export type EvidencePackAuditDetail = z.infer<typeof evidencePackAuditDetailSchema>;

/** Why a read or a download of an evidence pack was refused; the cause belongs to the event and is never in the answer. */
export const EVIDENCE_PACK_REFUSAL_CAUSES = ['not-found', 'grant', 'role', 'policy-version', 'source-changed', 'access-unchecked', 'integrity', 'legacy-record', 'unmasked-record', 'held-elements'] as const;

/** What a read or a download of a stored pack left: the pack, its hash and its size for one that was served; only the cause for one that was refused. Never a value, a name or a path. */
const evidencePackAccessAuditDetailSchema = z.union([
  z.strictObject({ packId: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/), sizeBytes: wholeCount }),
  z.strictObject({ cause: z.enum(EVIDENCE_PACK_REFUSAL_CAUSES) }),
]);

export type EvidencePackAccessAuditDetail = z.infer<typeof evidencePackAccessAuditDetailSchema>;

export const caseSummaryAuditDetailSchema = z.strictObject({
  elements: wholeCount,
  /** A keyed hash of what was named; absent where there is no key to make it with. */
  elementsSha256: sha256Hex.optional(),
  calls: wholeCount,
  modelRef: label.optional(),
  promptId: label.optional(),
  promptVersion: label.optional(),
  instructionsSha256: sha256Hex.optional(),
  /** The record of the click's calls; absent when the click ended before it was written. */
  runId: z.uuid().optional(),
  outcome: z.enum(CASE_SUMMARY_OUTCOMES),
  /** The sentences the checks kept and removed in the last reply they checked; absent when none was checked. */
  sentencesKept: wholeCount.optional(),
  sentencesRemoved: wholeCount.optional(),
});

export type CaseSummaryAuditDetail = z.infer<typeof caseSummaryAuditDetailSchema>;

/** What a Copy to notes leaves in its audit event: the run of the click the draft came from and how many sentences were kept, not kept, and whether the token had been copied; never a sentence. */
export const notesAuditDetailSchema = z.strictObject({ runId: z.uuid().optional(), copied: wholeCount, notCopied: wholeCount, alreadyCopied: z.boolean() });

export type NotesAuditDetail = z.infer<typeof notesAuditDetailSchema>;

/** How an assistant turn ended, as its closing audit event records it. */
export const ASSISTANT_TURN_OUTCOMES = ['answered', 'refused', 'failed', 'cancelled', 'clarification', 'confirmation'] as const;
export type AssistantTurnOutcome = (typeof ASSISTANT_TURN_OUTCOMES)[number];

/**
 * What an assistant turn leaves in its closing audit event: the route, how it ended, the intent or template, the keyed hash of the parameters (the one Ask makes), how many reads and model calls it made, the number of
 * elements its accepted summary cited, the model and prompt of the router call, its tokens and the record of its calls; never a message, a reply, a value or an instruction. A count the turn does not have is absent, never 0.
 */
export const assistantTurnAuditDetailSchema = z.strictObject({
  route: z.enum(['ask', 'view', 'refuse']).optional(),
  outcome: z.enum(ASSISTANT_TURN_OUTCOMES),
  cause: label.optional(),
  /** For the cause `value-not-fit`: how the value failed (another type, not found, hidden), never the value. */
  valueKind: z.enum(ASK_VALUE_NOT_FIT_KINDS).optional(),
  failureKind: label.optional(),
  intent: label.optional(),
  templateId: z.enum([...ASK_TEMPLATE_IDS, SAVED_PATTERN_TEMPLATE_ID]).optional(),
  paramsHash: sha256Hex.optional(),
  steps: wholeCount.optional(),
  citedElements: wholeCount.optional(),
  /** An answer written as a table: the form, and how many rows it shows, how many the checks removed and how many the model wrote beyond the 25 shown (the last two absent when none); never a cell, a column label or a title. */
  form: z.literal('table').optional(),
  tableRowsShown: wholeCount.optional(),
  tableRowsDropped: wholeCount.optional(),
  tableRowsNotShown: wholeCount.optional(),
  /** How many cites the server added to the rows shown: the ends of the relationships they cite (absent when none); never a key or a title. */
  tableCitesAdded: wholeCount.optional(),
  /** How many read results a request of the turn replaced by a note, because it would not have fitted and the newest result repeats them line for line (absent when none): a count only. */
  resultsStubbed: wholeCount.optional(),
  /** An answer with lists: how many items they show and how many the checks removed or the total of 12 cut (the last absent when none); never an item or a label. */
  listItemsShown: wholeCount.optional(),
  listItemsDropped: wholeCount.optional(),
  /** How many elements the person had selected on the canvas that the turn kept (those in the view): a count, never a key. */
  selectedElements: wholeCount.optional(),
  /** When an AI case summary was attached and used: how many of its sentences still held and how many did not; never a sentence. */
  summarySentencesKept: wholeCount.optional(),
  summarySentencesDropped: wholeCount.optional(),
  modelCalls: wholeCount,
  /** Whether any text the turn sent to a model held the value of a property of an element (a masked form included), as opposed to names, types and structure; absent when the turn made no model call; never a value. */
  propertyValuesSent: z.boolean().optional(),
  modelRef: label.optional(),
  promptId: label.optional(),
  promptVersion: label.optional(),
  instructionsSha256: sha256Hex.optional(),
  tokensIn: tokensSchema.optional(),
  tokensOut: tokensSchema.optional(),
  runId: z.uuid().optional(),
  /** The record of the waiting turn this turn goes on from, after the analyst's decision. */
  resumes: z.uuid().optional(),
});

export type AssistantTurnAuditDetail = z.infer<typeof assistantTurnAuditDetailSchema>;

/** How a step of an agent turn ended, as its event records it: what the tool answered, or why the host did not run it (not offered, denied, over a ceiling, invalid arguments). */
export const ASSISTANT_STEP_OUTCOMES = ['ok', 'partial', 'refused', 'failed', 'not-offered', 'denied', 'over-ceiling', 'invalid-arguments', 'waited', 'cancelled', 'deadline'] as const;
export type AssistantStepOutcome = (typeof ASSISTANT_STEP_OUTCOMES)[number];
/** The kinds of tool a step may name: the three kinds of the library's tools and the product's own. */
export const ASSISTANT_STEP_TOOL_KINDS = ['read', 'analysis', 'screening', 'intent', 'template', 'pattern', 'view', 'typology', 'ai-notes', 'ai-summary'] as const;
const STEP_COUNT_QUALITIES = ['exact', 'estimated', 'lowerBound', 'unknown'] as const;
const STEP_STOP_CODES = ['cancelled', 'deadline', 'limit-elements', 'limit-edges', 'limit-path-length', 'limit-cycles', 'limit-steps', 'member-data-unavailable'] as const;
/** The prefixes of the codes of a two-run summary, one for each of its runs. */
export const ASSISTANT_STEP_RUN_PREFIXES = ['fan-', 'rapid-movement-'] as const;
const STEP_OTHER_CODES = ['unknown-algorithm', 'invalid-settings', 'invalid-projection', 'invalid-limits', 'limit-above-ceiling', 'invalid-arguments', 'input-empty', 'unexpected-error', 'not-readable', 'view-keys', 'output-mismatch', 'invalid-result', 'budget', 'groups-cut', 'members-cut', 'projection-refused', 'incomplete', 'edges-without-end', 'no-relationship-read', 'widening-cut', 'unknown'] as const;

/** The completion codes an analysis step may record: the library's stop codes, those of its two-run summary with their run prefix, and the host's own; a code outside the list is never recorded. */
export const ASSISTANT_STEP_CODES: readonly string[] = [...STEP_STOP_CODES, ...ASSISTANT_STEP_RUN_PREFIXES.flatMap((prefix) => STEP_STOP_CODES.map((code) => `${prefix}${code}`)), ...STEP_OTHER_CODES];
const MAX_STEP_CODES = 8;
const STEP_CODE_SET: ReadonlySet<string> = new Set(ASSISTANT_STEP_CODES);
const stepCodeSchema = z.string().refine((code) => STEP_CODE_SET.has(code), { message: 'a step code is one of the listed completion codes' });
const MAX_STEP_PARAMETERS = 32;
const stepParameterSchema = z
  .strictObject({ name: label, count: wholeCount.optional(), sha256: sha256Hex.optional(), names: z.array(label).min(1).max(MAX_STEP_PARAMETERS).optional(), quality: z.enum(STEP_COUNT_QUALITIES).optional() })
  .refine((parameter) => [parameter.count, parameter.sha256, parameter.names].filter((held) => held !== undefined).length === 1, { message: 'a parameter holds a count, a hash or the names of the mapping it used, one of the three' })
  .refine((parameter) => parameter.quality === undefined || parameter.count !== undefined, { message: 'only a count carries a quality' });

/**
 * What one step of an agent turn leaves in its event: the step's ID and the tool's dispatch ID (both minted by the host), the tool and its kind, the registered operation it read through, its parameters by name with a count, a hash or the names of the mapping it used (a property or a type of the
 * mapping, never a value), how it ended, the count qualities of what it returned, its cost and, when the caller names one, the plan check it belongs to and the operator lists it used (ID and hash). A step the host refused before dispatch
 * carries no operation and a zero cost; a refusal for invalid arguments names the fields, never the values; a refusal over a ceiling names the ceiling.
 */
export const assistantStepAuditDetailSchema = z
  .strictObject({
    stepId: label,
    dispatchId: label,
    tool: label,
    kind: z.enum(ASSISTANT_STEP_TOOL_KINDS).optional(),
    operation: label.optional(),
    parameters: z.array(stepParameterSchema).max(MAX_STEP_PARAMETERS).optional(),
    fields: z.array(label).max(MAX_STEP_PARAMETERS).optional(),
    ceiling: label.optional(),
    outcome: z.enum(ASSISTANT_STEP_OUTCOMES),
    coverage: z.array(z.enum(STEP_COUNT_QUALITIES)).max(8).optional(),
    /** The completion codes of the result, as the library and the host name them (never a value), at most eight, each once. */
    codes: z.array(stepCodeSchema).min(1).max(MAX_STEP_CODES).optional(),
    cost: z.strictObject({ reads: wholeCount, pages: wholeCount, rows: wholeCount, timeMs: wholeCount }),
    checkId: label.optional(),
    lists: z.array(z.strictObject({ listId: label, sha256: sha256Hex })).max(16).optional(),
  })
  .refine((detail) => (detail.outcome === 'not-offered') === (detail.kind === undefined), { message: 'a tool kind is named unless the tool was not offered' })
  .refine((detail) => (detail.outcome === 'over-ceiling') === (detail.ceiling !== undefined), { message: 'a ceiling is named exactly when the step is over one' })
  .refine((detail) => (detail.outcome === 'invalid-arguments') === (detail.fields !== undefined), { message: 'fields are named exactly when the arguments are invalid' })
  .refine((detail) => detail.codes === undefined || new Set(detail.codes).size === detail.codes.length, { message: 'a completion code is listed once' })
  .refine((detail) => !['not-offered', 'denied', 'over-ceiling', 'invalid-arguments'].includes(detail.outcome) || (detail.operation === undefined && detail.cost.reads + detail.cost.pages + detail.cost.rows === 0), {
    message: 'a step refused before dispatch reads nothing',
  });

export type AssistantStepAuditDetail = z.infer<typeof assistantStepAuditDetailSchema>;

/** That a person cleared their own thread, and whether they had one to delete; nothing else: no text, no count of turns, no hash, no run id. */
const threadClearAuditDetailSchema = z.strictObject({ cleared: z.boolean() });
/** What a removal of kept chats records: the rule that removed them and where it came from, and no count or investigation. */
const threadRemovalAuditDetailSchema = z.strictObject({ rule: z.literal('clear'), origin: z.enum(['console', 'variable', 'default']) });
type ThreadClearAuditDetail = z.infer<typeof threadClearAuditDetailSchema>;

/** Why a call to an AI route was refused, as the event `ai.route_refused` records it: the feature is switched off, the settings that say whether it is could not be read, the routes are mounted while no AI provider is configured, or the person's role may not use AI features. */
const AI_ROUTE_REFUSAL_REASONS = ['ai-off', 'no-provider', 'role-not-allowed', 'settings-unavailable'] as const;

/** How many property values and titles a read returned cut or left out, and the byte limit that applied (the source's `max_value_bytes`); never a key, a value or a text. A read that cut nothing has none. */
const valuesCutSchema = z.strictObject({ values: z.number().int().positive(), limit: z.number().int().positive() });
type ValuesCut = z.infer<typeof valuesCutSchema>;

/**
 * What an outside lookup left in the audit log, one phase at a time. Identifiers, closed lists and counts only: the send identifier (the approval's own), the destination's identifier, the
 * operator's parameter names, a keyed hash of the payload, the outcome and the bytes read. Never a value, a returned text, a URL or a credential.
 */
const lookupAuditDetailSchema = z.discriminatedUnion('phase', [
  z.strictObject({
    phase: z.literal('send'),
    sendId: z.string().uuid(),
    destinationId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    parameters: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)).min(1).max(12),
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z
    .strictObject({ phase: z.literal('outcome'), sendId: z.string().uuid(), outcome: z.enum(LOOKUP_OUTCOMES), code: z.enum(LOOKUP_UNAVAILABLE_CODES).optional(), sizeBytes: wholeCount, dispatched: z.enum(LOOKUP_DISPATCH_STATES).optional() })
    .refine((detail) => (detail.outcome === 'unavailable') === (detail.code !== undefined), { message: 'only an unavailable lookup carries a code' }),
  z.strictObject({ phase: z.literal('unconfirmed'), sendId: z.string().uuid(), outcome: z.enum(LOOKUP_OUTCOMES), dispatched: z.enum(LOOKUP_DISPATCH_STATES).optional() }),
  z.strictObject({ phase: z.literal('approval'), reason: z.enum(['denied', 'expired', 'used-up']), destinationId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).optional() }),
  /** A lookup refused to the person before anything was read or sent. */
  z.strictObject({ phase: z.literal('refused'), reason: z.literal('lookup-not-allowed'), destinationId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).optional() }),
]);
type LookupAuditDetail = z.infer<typeof lookupAuditDetailSchema>;

/** How an agent run ended, as its closing event states it: the one closed list of states and of the causes each can carry. */
export const AGENT_RUN_ENDED_STATES = ['finished', 'found-nothing', 'cancelled', 'failed', 'limit-reached'] as const;
export const AGENT_RUN_CAUSES = ['cancelled-by-user', 'access-lost', 'access-unchecked', 'plan-error', 'dispatch-error', 'audit', 'store', 'restart', 'reads', 'time', 'steps', 'rows', 'record-size'] as const;
/** Why a run's record went: the way the run ended (a cleared record), or the retention of a record that was kept for a result. */
/** The causes each ended state can carry: a run with a result has none, every other ended state names one of its own. */
const AGENT_RUN_CAUSES_OF: Readonly<Record<(typeof AGENT_RUN_ENDED_STATES)[number], readonly (typeof AGENT_RUN_CAUSES)[number][]>> = {
  finished: [],
  'found-nothing': [],
  cancelled: ['cancelled-by-user', 'access-lost'],
  failed: ['access-unchecked', 'plan-error', 'dispatch-error', 'audit', 'store', 'restart'],
  'limit-reached': ['reads', 'time', 'steps', 'rows', 'record-size'],
};

export const agentRunCauseFits = (state: (typeof AGENT_RUN_ENDED_STATES)[number], cause: (typeof AGENT_RUN_CAUSES)[number] | undefined): boolean => (cause === undefined ? AGENT_RUN_CAUSES_OF[state].length === 0 : AGENT_RUN_CAUSES_OF[state].includes(cause));

export const AGENT_RUN_EXPIRY_REASONS = ['cancelled', 'time-limit', 'restart', 'limit', 'failed', 'retention'] as const;
/** Why the answer of a run's start was not kept for a retry. */
export const AGENT_RUN_ANSWER_NOT_KEPT_REASONS = ['idempotency-save-failed'] as const;

/** Why a decision on a waiting step was refused for the owner of the run: the source is no longer readable, what the run was bound to changed, or the step cannot be decided now (decided, lapsed, another wait, not waiting, ended). */
export const AGENT_RUN_DECISION_REFUSAL_CAUSES = ['access', 'binding', 'unavailable'] as const;
/** Why a start was refused before anything was read. */
export const AGENT_RUN_REFUSALS = ['not-available', 'closed', 'already-running', 'invalid-plan'] as const;

/** The reads of the source's schema a run made, which its reads do not count: exact, or unknown when the process that closed the run did not count them; never a low number. */
const schemaReadsCostSchema = z.discriminatedUnion('quality', [z.strictObject({ quality: z.literal('exact'), value: wholeCount }), z.strictObject({ quality: z.literal('unknown') })]);
export type SchemaReadsCost = z.infer<typeof schemaReadsCostSchema>;

/** What a run's start and end leave in the audit log: identifiers, closed lists and counts only, never a value, a title or a text. */
export const agentRunAuditDetailSchema = z.discriminatedUnion('phase', [
  z.strictObject({
    phase: z.literal('started'),
    runId: z.string().uuid(),
    planVersion: label,
    limits: z.strictObject({ reads: wholeCount, timeMs: wholeCount, steps: wholeCount, rows: wholeCount, references: wholeCount }),
    versions: z.strictObject({ policy: label, mapping: label, mask: z.boolean(), patternList: label.optional() }),
  }),
  z
    .strictObject({
      phase: z.literal('closed'),
      runId: z.string().uuid(),
      state: z.enum(AGENT_RUN_ENDED_STATES),
      cause: z.enum(AGENT_RUN_CAUSES).optional(),
      steps: wholeCount,
      refusedSteps: wholeCount,
      /** Steps stopped by the signal whose own event could not be stored: present only when there was one, so a reader knows the step events of this run are incomplete. */
      unconfirmedSteps: wholeCount.optional(),
      /** `schemaReads` is absent from the events of runs closed before it was counted. */
      cost: z.strictObject({ reads: wholeCount, rows: wholeCount, timeMs: wholeCount, modelCalls: wholeCount, schemaReads: schemaReadsCostSchema.optional() }),
    })
    .refine((detail) => agentRunCauseFits(detail.state, detail.cause), { message: 'a run with a result has no cause; every other ended state names one of its own causes' }),
  z.strictObject({ phase: z.literal('refused'), reason: z.enum(AGENT_RUN_REFUSALS) }),
  /** A run whose start was stored and whose end could not be: the run ID only. */
  z.strictObject({ phase: z.literal('unconfirmed'), runId: z.string().uuid() }),
  /** A run's record is gone: the run ID and why. */
  z.strictObject({ phase: z.literal('expired'), runId: z.string().uuid(), reason: z.enum(AGENT_RUN_EXPIRY_REASONS) }),
  /** A removal of expired runs that failed and was rolled back: it will be retried; nothing else is said. */
  z.strictObject({ phase: z.literal('removal-failed') }),
  /** The answer of a run's start could not be kept for a retry with the same key: a retry after the run has ended may start another run, which this event tells apart. The run ID and why only, never the key. */
  z.strictObject({ phase: z.literal('answer-not-kept'), runId: z.string().uuid(), reason: z.enum(AGENT_RUN_ANSWER_NOT_KEPT_REASONS) }),
  /** A decision on a waiting step that won: written in the transaction that writes it to the run, so it exists if and only if the decision stands. The run, the wait, the step's key and the decision. */
  z.strictObject({ phase: z.literal('decision'), runId: z.string().uuid(), waitId: z.string().uuid(), stepKey: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/), decision: z.enum(['confirm', 'decline']) }),
  /** A decision on a waiting step refused for the owner of the run, written before the refusal is answered: the run and the cause only. */
  z.strictObject({ phase: z.literal('decision-refused'), runId: z.string().uuid(), cause: z.enum(AGENT_RUN_DECISION_REFUSAL_CAUSES) }),
]);
export type AgentRunAuditDetail = z.infer<typeof agentRunAuditDetailSchema>;

/** Why a save of a checked list was refused: the investigation is read-only, its source changed, the investigation or run is not found, the run has not ended, what the list depends on changed, or it was saved already. */
const SAVED_LIST_REFUSALS = ['investigation-read-only', 'source-changed', 'not-found', 'run-not-ended', 'record-no-longer-valid', 'already-saved'] as const;

/**
 * What a save of a checked list leaves in the audit log: the saved list, its run, the list it replaced, the versions it was saved under and how many checks are in each state; or, for a refusal, the reason only. Never a value, a
 * label or a reference.
 */
const savedListAuditDetailSchema = z.discriminatedUnion('phase', [
  z.strictObject({
    phase: z.literal('saved'),
    listId: z.uuid(),
    runId: z.uuid(),
    replaced: z.uuid().optional(),
    // `sourceIdentity` is in stored events of earlier releases only: it is a plain hash of the connection, so a guessed address could be confirmed from it
    versions: z.strictObject({ policy: label, mask: z.boolean(), mapping: label, plan: label, sourceIdentity: label.optional() }),
    checks: z.strictObject({ completed: wholeCount, partial: wholeCount, failed: wholeCount, 'not-run': wholeCount }),
  }),
  z.strictObject({ phase: z.literal('refused'), reason: z.enum(SAVED_LIST_REFUSALS) }),
]);
export type SavedListAuditDetail = z.infer<typeof savedListAuditDetailSchema>;

const roleChangeAuditDetailSchema = z.strictObject({ from: roleSchema.nullable(), to: roleSchema.nullable() });
type RoleChangeAuditDetail = z.infer<typeof roleChangeAuditDetailSchema>;

const ownerTransferAuditDetailSchema = z.strictObject({ from: z.uuid(), to: z.uuid() });
type OwnerTransferAuditDetail = z.infer<typeof ownerTransferAuditDetailSchema>;

const grantChangeAuditDetailSchema = z.strictObject({ change: z.enum(['granted', 'revoked', 'sensitive-on', 'sensitive-off']), grantsVersion: wholeCount, viewSensitive: z.boolean() });
type GrantChangeAuditDetail = z.infer<typeof grantChangeAuditDetailSchema>;

/** How many `pii` properties one source may mark, and how long one `<entity type>.<property>` may be: what the record of a reveal can list. */
export const MAX_SENSITIVE_FIELD_KEYS = 2000;
export const MAX_SENSITIVE_FIELD_KEY = 512;

/** What a reveal of personal data uncovers: the keys the mapping marks, as `<entity type>.<property>`, never a value. */
const sensitiveAccessAuditDetailSchema = z.strictObject({ fields: z.array(z.string().min(1).max(MAX_SENSITIVE_FIELD_KEY)).max(MAX_SENSITIVE_FIELD_KEYS) });
type SensitiveAccessAuditDetail = z.infer<typeof sensitiveAccessAuditDetailSchema>;

const membershipChangeAuditDetailSchema = z.strictObject({ added: wholeCount, removed: wholeCount });
type MembershipChangeAuditDetail = z.infer<typeof membershipChangeAuditDetailSchema>;

/** A change of a team: the version it made or removed, how many memberships a delete ended and whose membership a change was; never a name. */
const teamChangeAuditDetailSchema = z.strictObject({ version: wholeCount, removed: wholeCount.optional(), personId: z.uuid().optional() });

/** What the retention removed, as the database function that removes it writes it: a month with the count of its events and what was checked of its signatures, or the count of pattern history rows. */
export const retentionAuditDetailSchema = z.union([
  z.strictObject({ month: z.string().regex(/^\d{4}-\d{2}$/), events: wholeCount, signatures: z.enum(['checked', 'not-checked-signing-date', 'not-checked-no-key']) }),
  z.strictObject({ events: wholeCount }),
]);

/** What a rebind of a source left: the identity, as a keyed hash, that its investigations have now, how many were changed, and the identities they had before, the first ten of them, with how many there were. */
const rebindAuditDetailSchema = z.strictObject({ identityHash: sha256Hex, investigations: wholeCount, oldIdentityHashes: z.array(sha256Hex).max(10), oldIdentityHashCount: wholeCount });

/** The most bytes a mapping file may hold: the load refuses a larger one. */
export const MAX_MAPPING_BYTES = 1024 * 1024;

// the load caps neither a type name nor the number of types, only the file: each name and each distinct name takes a byte of it at least
const typeNamesSchema = z.array(z.string().min(1).max(MAX_MAPPING_BYTES)).max(MAX_MAPPING_BYTES);
const typesOfRuleSchema = z.strictObject({ entities: typeNamesSchema, relationships: typeNamesSchema });
/** For each role a change of a source's recorded type rules touched, the type names it newly hides and newly shows. A role whose rule changed only in the labels it covers has empty lists. */
const typeRulesAuditDetailSchema = z
  .partialRecord(roleSchema, z.strictObject({ hidden: typesOfRuleSchema, shown: typesOfRuleSchema }))
  .refine((roles) => Object.keys(roles).length > 0, { message: 'a change names a role' });
type TypeRulesAuditDetail = z.infer<typeof typeRulesAuditDetailSchema>;

/** A saved change of one of the console's settings: its key, the value before and after, and the version the change made. */
const settingChangeAuditDetailSchema = z.union([
  z.strictObject({ key: z.enum(SETTING_KEYS as readonly [string, ...string[]]), from: z.boolean(), to: z.boolean(), version: wholeCount }),
  z.strictObject({ key: z.literal(AUDIT_RETENTION_KEY), from: auditRetentionValueSchema, to: auditRetentionValueSchema, version: wholeCount }),
  z.strictObject({ key: z.literal(EXPORT_RETENTION_KEY), from: dayRetentionValueSchema, to: dayRetentionValueSchema, version: wholeCount }),
  z.strictObject({ key: z.literal(DELETED_RETENTION_KEY), from: dayRetentionValueSchema, to: dayRetentionValueSchema, version: wholeCount }),
  z.strictObject({ key: z.literal(THREAD_RETENTION_KEY), from: threadRetentionValueSchema, to: threadRetentionValueSchema, version: wholeCount }),
]);

/** A saved change of a source's query limits: the version it made, and each limit the person changed, before and after. */
const limitsChangeAuditDetailSchema = z.strictObject({ version: wholeCount, changes: z.array(adminLimitChangeSchema).max(adminLimitKeys.length) });

/** What the test of a configured model left: the model as configured and, once it was called, how that ended and what it cost; never a word of the reply. */
const connectionTestAuditDetailSchema = z.strictObject({ modelRef: label, outcome: z.enum(AI_CONNECTION_OUTCOMES).optional(), durationMs: wholeCount.optional(), tokensIn: tokensSchema.optional(), tokensOut: tokensSchema.optional() });

/** The per-action fields of an audit event, one shape at a time: every shape holds counts, codes and names from the mapping only. */
export const auditDetailSchema = z.union([
  z.strictObject({ rebind: rebindAuditDetailSchema }),
  z.strictObject({ setting: settingChangeAuditDetailSchema }),
  z.strictObject({ limitsChange: limitsChangeAuditDetailSchema }),
  z.strictObject({ typeRules: typeRulesAuditDetailSchema }),
  z.strictObject({ retention: retentionAuditDetailSchema }),
  z.strictObject({ roleChange: roleChangeAuditDetailSchema }),
  z.strictObject({ ownerTransfer: ownerTransferAuditDetailSchema }),
  z.strictObject({ link: z.strictObject({ outcome: linkOutcomeSchema }) }),
  z.strictObject({ membershipChange: membershipChangeAuditDetailSchema }),
  z.strictObject({ teamChange: teamChangeAuditDetailSchema }),
  z.strictObject({ grantChange: grantChangeAuditDetailSchema }),
  z.strictObject({ sensitiveAccess: sensitiveAccessAuditDetailSchema }),
  z.strictObject({ oversightList: z.strictObject({ status: z.enum(['open', 'closed', 'archived']), rows: wholeCount }) }),
  z.strictObject({ reason: z.enum(['cancelled', 'timeout', 'policy-unavailable', ...AI_ROUTE_REFUSAL_REASONS]) }),
  z.strictObject({ target: z.enum(['entity', 'evidence']), type: z.string().optional() }),
  z.strictObject({ counts: z.strictObject({ nodes: wholeCount, edges: wholeCount, missing: wholeCount }) }),
  z.strictObject({ delivered: z.strictObject({ items: wholeCount }) }),
  z.strictObject({
    export: z.strictObject({
      format: z.enum(EXPORT_REQUEST_FORMATS),
      /** Present only for an export of the table: which tab, and how many rows and columns the file holds. */
      kind: z.enum(['table-csv', 'audit-csv']).optional(),
      /** Only of an export of the audit log: the days, what it was narrowed to (a person by ID only). */
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      actorId: z.uuid().optional(),
      action: z.string().min(1).max(100).optional(),
      result: z.enum(AUDIT_RESULTS).optional(),
      tab: z.enum(TABLE_TABS).optional(),
      rows: wholeCount.optional(),
      columns: wholeCount.optional(),
      entities: wholeCount.optional(),
      relationships: wholeCount.optional(),
      maskedFields: wholeCount.optional(),
      refusal: z.enum(['access-changed', 'export-source-changed', 'summary-refused', 'export-not-allowed', 'support-not-listed', 'ends-not-matching']).optional(),
      /** That the AI case summary was included: the run it came from and how many sentences were kept and dropped; never a sentence. */
      summary: z.strictObject({ runId: z.string().min(1), kept: wholeCount, dropped: wholeCount }).optional(),
    }),
  }),
  z.strictObject({ ai: aiAuditDetailSchema }),
  z.strictObject({ askRun: askRunAuditDetailSchema }),
  z.strictObject({ summary: caseSummaryAuditDetailSchema }),
  z.strictObject({ evidencePack: evidencePackAuditDetailSchema }),
  z.strictObject({ evidencePackAccess: evidencePackAccessAuditDetailSchema }),
  z.strictObject({ notes: notesAuditDetailSchema }),
  z.strictObject({ turn: assistantTurnAuditDetailSchema }),
  z.strictObject({ threadClear: threadClearAuditDetailSchema }),
  z.strictObject({ threadRemoval: threadRemovalAuditDetailSchema }),
  z.strictObject({ lookup: lookupAuditDetailSchema }),
  z.strictObject({ step: assistantStepAuditDetailSchema }),
  z.strictObject({ run: agentRunAuditDetailSchema }),
  z.strictObject({ savedList: savedListAuditDetailSchema }),
  z.strictObject({ fileQuery: z.strictObject({ intent: z.string().regex(ASK_INTENT_NAME).optional(), queryHash: z.string().regex(/^[0-9a-f]{64}$/).optional(), cut: valuesCutSchema.optional() }), reason: z.enum(['cancelled', 'timeout', 'policy-unavailable', 'file-query-masked', 'file-query-restricted']).optional() }),
  z.strictObject({ cut: valuesCutSchema }),
  z.strictObject({ connectionTest: connectionTestAuditDetailSchema }),
  // the one raw address the audit log holds, on the sign-ins of the break-glass account
  z.strictObject({ clientAddress: z.union([z.ipv4(), z.ipv6()]) }),
]);

export type AuditDetail =
  | { readonly threadRemoval: z.infer<typeof threadRemovalAuditDetailSchema>; readonly grantChange?: never; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly retention?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What a rebind of a source changed: keyed identity hashes and counts, never an address or a name. */
  | { readonly rebind: z.infer<typeof rebindAuditDetailSchema>; readonly grantChange?: never; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly retention?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never; }
  /** The type names a change of a source's recorded rules newly hides from and newly shows each role. */
  | { readonly typeRules: TypeRulesAuditDetail; readonly grantChange?: never; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly retention?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** How the check of a deep link went: the outcome only, never the link. */
  | { readonly link: { readonly outcome: LinkOutcome }; readonly grantChange?: never; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly retention?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What the retention removed: a month, counts and a code only. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly retention: z.infer<typeof retentionAuditDetailSchema>; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What a change of a person's grants was and the version of their grants after it: a code and a count, never a person or a source name. */
  | { readonly grantChange: GrantChangeAuditDetail; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** The field keys a reveal of personal data uncovers; never a value. */
  | { readonly grantChange?: never; readonly sensitiveAccess: SensitiveAccessAuditDetail; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** The address a sign-in of the break-glass account came from; no other event holds one. */
  | { readonly grantChange?: never; readonly clientAddress: string; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly counts?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly export?: never; readonly ai?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** A person's role before and after; `null` is no role. */
  | { readonly grantChange?: never; readonly roleChange: RoleChangeAuditDetail; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** Whose investigations moved, and to whom: account IDs only. */
  | { readonly ownerTransfer: OwnerTransferAuditDetail; readonly teamChange?: never; readonly retention?: never; readonly grantChange?: never; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never }
  /** A change of a team. */
  | { readonly teamChange: z.infer<typeof teamChangeAuditDetailSchema>; readonly ownerTransfer?: never; readonly grantChange?: never; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly retention?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** How many team memberships a sign-in made and ended: counts only, never a group name. */
  | { readonly grantChange?: never; readonly membershipChange: MembershipChangeAuditDetail; readonly roleChange?: never; readonly cut?: never; readonly step?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never; readonly summary?: never; readonly evidencePack?: never; readonly evidencePackAccess?: never; readonly notes?: never; readonly turn?: never; readonly threadClear?: never; readonly lookup?: never; readonly run?: never; readonly savedList?: never }
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly reason: 'cancelled' | 'timeout' | 'policy-unavailable' | (typeof AI_ROUTE_REFUSAL_REASONS)[number]; readonly target?: never; readonly type?: never; readonly counts?: never; readonly export?: never; readonly ai?: never; readonly fileQuery?: never; readonly askRun?: never }
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly target: 'entity' | 'evidence'; readonly type?: string; readonly reason?: never; readonly counts?: never; readonly export?: never; readonly ai?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** How many items a stored answer that was handed out held: a count only. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly delivered: { readonly items: number }; readonly counts?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly export?: never; readonly ai?: never; readonly fileQuery?: never; readonly askRun?: never; readonly oversightList?: never }
  /** A console setting before and after. */
  | { readonly setting: z.infer<typeof settingChangeAuditDetailSchema>; readonly grantChange?: never; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly retention?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** The query limits of a source before and after a save. */
  | { readonly limitsChange: z.infer<typeof limitsChangeAuditDetailSchema>; readonly grantChange?: never; readonly roleChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly retention?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** A page of the oversight list: the status asked for and how many rows it held; never a title, a name or search text. */
  | { readonly oversightList: { readonly status: 'open' | 'closed' | 'archived'; readonly rows: number }; readonly grantChange?: never; readonly roleChange?: never; readonly cut?: never; readonly step?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never; readonly summary?: never; readonly evidencePack?: never; readonly evidencePackAccess?: never; readonly notes?: never; readonly turn?: never; readonly threadClear?: never; readonly lookup?: never; readonly run?: never; readonly savedList?: never; readonly membershipChange?: never; readonly delivered?: never }
  /** How many items a read by references returned and could not find: counts only, never a value or an ID. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly counts: Readonly<Record<'nodes' | 'edges' | 'missing', number>>; readonly reason?: never; readonly target?: never; readonly type?: never; readonly export?: never; readonly ai?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What an export or a download of one was: the format, and for an export how many items it holds and how many fields were masked; never a value, an ID or a file name; a refused download adds which of the two refusals it was. */
  | {
      readonly grantChange?: never;
      readonly membershipChange?: never;
      readonly cut?: never;
      readonly step?: never;
      readonly export: { readonly format: 'json' | 'csv' | 'png'; readonly kind?: 'table-csv' | 'audit-csv'; readonly from?: string; readonly to?: string; readonly actorId?: string; readonly action?: string; readonly result?: AuditResult; readonly tab?: TableTab; readonly rows?: number; readonly columns?: number; readonly entities?: number; readonly relationships?: number; readonly maskedFields?: number; readonly refusal?: 'access-changed' | 'export-source-changed' | 'summary-refused' | 'export-not-allowed' | 'support-not-listed' | 'ends-not-matching'; readonly summary?: { readonly runId: string; readonly kept: number; readonly dropped: number } };
      readonly counts?: never;
      readonly reason?: never;
      readonly target?: never;
      readonly type?: never;
      readonly ai?: never;
      readonly askRun?: never;
      readonly fileQuery?: never;
    }
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly ai: AiAuditDetail; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** A run of a file query of the Ask folder: the intent's name and the SHA-256 of its query (each present only when the folder holds the intent) and, for a read that was cancelled, timed out or refused for the mask, for what is hidden from the person or because the policy could not decide, the reason; never an entity value, a query text, a property name or a row. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly fileQuery: { readonly intent?: string; readonly queryHash?: string; readonly cut?: ValuesCut }; readonly reason?: 'cancelled' | 'timeout' | 'policy-unavailable' | 'file-query-masked' | 'file-query-restricted'; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly target?: never; readonly type?: never; readonly askRun?: never }
  /** What a question of Ask was: the intent, the outcome or cause, and hashes and counts only. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly askRun: AskRunAuditDetail; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never }

  /** How an assistant turn ended: the route, outcome, hashes and counts only. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly turn: AssistantTurnAuditDetail; readonly summary?: never; readonly notes?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** One step of an agent turn: the tool, how it ended, counts and hashes only. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step: AssistantStepAuditDetail; readonly lookup?: never; readonly threadClear?: never; readonly turn?: never; readonly summary?: never; readonly notes?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** How an agent run started, ended or was refused: ids, closed lists and counts only. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly run: AgentRunAuditDetail; readonly step?: never; readonly cut?: never; readonly lookup?: never; readonly threadClear?: never; readonly turn?: never; readonly summary?: never; readonly notes?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** How a save of a checked list went: ids, versions, counts and a closed reason only. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly savedList: SavedListAuditDetail; readonly run?: never; readonly step?: never; readonly cut?: never; readonly lookup?: never; readonly threadClear?: never; readonly turn?: never; readonly summary?: never; readonly notes?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What an outside lookup left: the phase, the send identifier, the destination, parameter names, the payload hash, the outcome and the size; never a value. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly lookup: LookupAuditDetail; readonly threadClear?: never; readonly turn?: never; readonly summary?: never; readonly notes?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** That a person cleared their own thread. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly threadClear: ThreadClearAuditDetail; readonly turn?: never; readonly summary?: never; readonly notes?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What a Copy to notes was: the run, and counts. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly notes: NotesAuditDetail; readonly summary?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What a click of the case summary was: counts, hashes, the model and prompt used and the outcome. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly summary: CaseSummaryAuditDetail; readonly notes?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What a capture of an evidence pack left: the pack, its hash, counts and size. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly evidencePack: EvidencePackAuditDetail; readonly summary?: never; readonly notes?: never; readonly turn?: never; readonly threadClear?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What a read or a download of a stored evidence pack left: the pack, its hash and size, or the cause of a refusal. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly evidencePackAccess: EvidencePackAccessAuditDetail; readonly evidencePack?: never; readonly summary?: never; readonly notes?: never; readonly turn?: never; readonly threadClear?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** A read of the gate that returned values cut or left out at the bound: how many, and the limit; counts only. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly step?: never; readonly cut: ValuesCut; readonly summary?: never; readonly notes?: never; readonly turn?: never; readonly threadClear?: never; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }
  /** What the test of a configured model left: the model, the outcome, the duration and the token counts. */
  | { readonly grantChange?: never; readonly membershipChange?: never; readonly cut?: never; readonly step?: never; readonly connectionTest: z.infer<typeof connectionTestAuditDetailSchema>; readonly ai?: never; readonly counts?: never; readonly export?: never; readonly reason?: never; readonly target?: never; readonly type?: never; readonly fileQuery?: never; readonly askRun?: never }

export function parseAuditDetail(value: unknown): AuditDetail {
  return auditDetailSchema.parse(value);
}

export interface AuditEvent {
  readonly actorId: string;
  /** `system` for work no person started, such as the purge of deleted investigations; `null` for an actor with no role. The store records the system actor as `system` even when its role is `null`, as on a read the product makes for itself. */
  readonly actorRole: z.infer<typeof roleSchema> | null | 'system';
  readonly action: string;
  readonly result: AuditResult;
  readonly sourceId?: string;
  readonly investigationId?: string;
  readonly resourceType?: string;
  readonly resourceRef?: string;
  readonly traceId: string;
  /** Per-action fields of the event; the Community sink keeps none. */
  readonly detail?: AuditDetail;
}

/** A database transaction a privileged event is inserted through, so it commits or rolls back with the change it records. */
export interface AuditTransaction {
  query(text: string, values?: readonly unknown[]): Promise<unknown>;
  /** Runs `run` once the transaction has committed, and never otherwise. Without it, what may leave the database only after the commit is not sent at all. */
  readonly afterCommit?: (run: () => void) => void;
}

/** The transaction an owner hands with its events, and what the owner calls with the command its COMMIT answered: it says whether the transaction committed, and runs what waits only then. An owner reports a `false` as a failed commit: an aborted transaction answers `ROLLBACK` without an error, and an answer that names no command leaves the outcome unknown. */
export function auditTransaction(query: AuditTransaction['query']): { readonly transaction: AuditTransaction; readonly committed: (command: string | undefined) => boolean } {
  const waiting: (() => void)[] = [];
  return {
    transaction: { query, afterCommit: (run) => void waiting.push(run) },
    committed: (command) => {
      const due = waiting.splice(0);
      if (command !== 'COMMIT') return false;
      for (const run of due) {
        try {
          run();
        } catch {
          // the change is committed: what follows it cannot make it have failed
        }
      }
      return true;
    },
  };
}

/** What a caller may hand a sink beside the event. */
export interface AuditWriteOptions {
  /** Aborted when the writer stops waiting for the write; a sink ends the statement it started. */
  readonly signal?: AbortSignal;
  /** The transaction of the change the event records; a sink that stores events inserts through it and not through a connection of its own. */
  readonly transaction?: AuditTransaction;
}

export interface AuditSink {
  record(event: AuditEvent, options?: AuditWriteOptions): Promise<void>;
  /** Counts and logs, by its ids, an event the caller could not build; the queue of the application has it, a sink that stores events does not. */
  failed?(event: AuditEvent): void;
}

/** A sink that stores many events of one change at once: all of them, in the change's transaction, or none. */
export interface GroupedAuditSink extends AuditSink {
  recordAll(events: readonly AuditEvent[], options: AuditWriteOptions & { readonly transaction: AuditTransaction }): Promise<void>;
}

export function recordsGroups(sink: AuditSink): sink is GroupedAuditSink {
  return 'recordAll' in sink && typeof sink.recordAll === 'function';
}

/** What the preview's audit sink is given when it is built: the application's own database login and the limits that login's pool keeps, so the sink repeats no number of its own. */
export interface AuditSinkContext {
  readonly databaseUrl: string;
  readonly poolSize: number;
  readonly connectionTimeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly queryTimeoutMs: number;
  /** Makes the socket one connection uses, so the sink looks the database name up through the application's address cache; absent, each connection looks the name up itself. */
  readonly connectionStream?: () => Socket;
  /** Makes the version 7 uuid of a row. */
  readonly newId: () => string;
  readonly onConnectionError: () => void;
  /** Called once for each event the built-in store refused, with the event's ids and the fixed code of the refusal, never its detail or the database's text; absent, a refusal is only counted. */
  readonly onWriteRefused?: (fields: Readonly<Record<string, string>>) => void;
  /** The configured time one durable event write is given (`NEBURYX_AUDIT_WRITE_TIMEOUT_MS`), passed on to the stores the extension opens with this context. */
  readonly auditWriteTimeoutMs?: number;
  /** The built-in store groups the events of concurrent reads into one write: how long it holds the first one for the others (0: to the next turn of the loop; absent: 2) and the most rows of a group (absent: 64). */
  readonly batchWaitMs?: number;
  readonly batchMaxRows?: number;
}

export interface MountedAuditSink {
  readonly sink: AuditSink;
  /** Ends the sink's connections; a second call does nothing. */
  close(): Promise<void>;
}

/** The one event whose detail may hold a client address. */
const HOLDS_AN_ADDRESS = 'auth.break_glass.signin';

/** Whether this detail is one of the known shapes and may be written under this action. */
export function isAuditDetailOf(action: string, detail: unknown): boolean {
  const parsed = auditDetailSchema.safeParse(detail);
  return parsed.success && (action === HOLDS_AN_ADDRESS || !('clientAddress' in parsed.data));
}
