import { assistantTurnAnswerSchema, type AssistantTurnAnswer } from '@neburyx/contracts';

type Status = AssistantTurnAnswer['status'];

/**
 * The reviewed classification of what a turn's JSON answer may carry while its closing event cannot be stored: the answers that hold no source-derived data (a count of the message's words, a fixed sentence, nothing at all), each with the exact fields it may return.
 * Every other answer (an answer, a refusal that rests on a read, a result, a clarification, a confirmation, a failure that states a read, a limit with its reads) is withheld as `AUDIT_UNAVAILABLE`.
 */
export const TURN_BOOKKEEPING_FIELDS = {
  'too-long': ['status', 'words', 'limit'],
  'too-large': ['status', 'sentence'],
  'continue-invalid': ['status', 'sentence'],
  'choice-invalid': ['status', 'sentence'],
  'summary-invalid': ['status', 'sentence'],
  'confirmation-invalid': ['status', 'sentence'],
  cancelled: ['status'],
} as const satisfies Partial<Record<Status, readonly string[]>>;

const isBookkeeping = (status: Status): status is keyof typeof TURN_BOOKKEEPING_FIELDS => Object.hasOwn(TURN_BOOKKEEPING_FIELDS, status);

/** The answer cut to its classified fields, or nothing when its status is not classified as bookkeeping. */
export function bookkeepingAnswerOf(answer: AssistantTurnAnswer): AssistantTurnAnswer | undefined {
  try {
    if (!isBookkeeping(answer.status)) return undefined;
    const fields: readonly string[] = TURN_BOOKKEEPING_FIELDS[answer.status];
    const held: Record<string, unknown> = { ...answer };
    const parsed = assistantTurnAnswerSchema.safeParse(Object.fromEntries(Object.entries(held).filter(([key]) => fields.includes(key))));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
