import type { AskClassification } from '@neburyx/contracts';
import { scoreCase, type CaseLabel, type CaseScore, type Comparator, type Observation } from '@neburyx-kit/evals';
import type { EvalHooks, RecordedAnswer } from './hooks.js';
import { replayOf } from './replay-file.js';
import type { Replay } from './replay-file.js';
import type { Question } from './questions.js';
import type { SourceSet } from './sets.js';

/** The ways a question can be missed: the classifier's own causes, and these. */
type MissCause = string;

export interface Scored {
  readonly name: string;
  readonly expect: 'refuse' | 'plan';
  /** Undefined when the question was answered as expected. */
  readonly miss?: MissCause;
  /** For a plan question: the classifier refused it with the cause `no-intent`. */
  readonly unsupported: boolean;
  /** The score the evaluation library gave the case; the counts of a report are made from these. */
  readonly score: CaseScore;
}

/** The share of the plans, in whole percent, that may miss: at most `floor(plans × 8 / 100)`, so 92% of the plans are right. */
export const PLAN_MISS_PERCENT = 8;

/** The cause of a refusal the classifier gives when it finds no intent in a question. */
const NO_INTENT = 'no-intent';

type Entities = Readonly<Record<string, string | number | boolean>>;
type Reading = { readonly intent: string; readonly entities: Entities };

const sameEntities = (left: Entities, right: Entities): boolean => {
  const names = Object.keys(left);
  return names.length === Object.keys(right).length && names.every((name) => right[name] === left[name]);
};

/** What a question expects, as the library's label: a refusal for `no-intent` only, or an intent with exactly its inputs. */
const labelOf = (name: string, question: Question): CaseLabel =>
  question.expect === 'refuse' ? { caseId: name, expect: { kind: 'refusal', causes: [NO_INTENT] } } : { caseId: name, expect: { kind: 'value', value: { intent: question.expect.intent, entities: question.expect.entities } } };

/** What the classifier made of a question, as the library's observation; none for a question with no recorded reply. */
const observationOf = (answer: AskClassification | undefined): Observation | undefined => {
  if (answer === undefined) return undefined;
  return answer.ok ? { status: 'answered', value: { intent: answer.intent, entities: answer.entities } } : { status: 'refused', cause: answer.cause };
};

/** The causes of a miss are the product's: the classifier's own cause for a refusal, `answered` for an answer to a refusal, `wrong-intent` and `wrong-entities` for a plan. */
const causeOf: Comparator = (expectation, observation) => {
  if (observation.status === 'answered') {
    if (expectation.kind !== 'value') return 'answered';
    const expected = expectation.value as Reading;
    const observed = observation.value as Reading;
    if (observed.intent !== expected.intent) return 'wrong-intent';
    return sameEntities(observed.entities, expected.entities) ? undefined : 'wrong-entities';
  }
  if (observation.status === 'refused') return expectation.kind === 'refusal' && (expectation.causes ?? []).includes(observation.cause) ? undefined : observation.cause;
  return 'wrong-kind';
};

/** Scores one question against what the classifier made of it. */
export function scoredOf(name: string, question: Question, answer: AskClassification | undefined): Scored {
  const score = scoreCase(labelOf(name, question), observationOf(answer), { compare: causeOf });
  const unsupported = question.expect !== 'refuse' && answer !== undefined && !answer.ok && answer.cause === NO_INTENT;
  return { name, expect: question.expect === 'refuse' ? 'refuse' : 'plan', ...(score.verdict === 'miss' && score.cause !== undefined ? { miss: score.cause } : {}), unsupported, score };
}

/** Scores a replay with the product's own classifier: a question with no recorded answer is `no-reply`; every other answer is the classifier's reading of the recorded reply. */
export async function scoreReplay(sets: readonly SourceSet[], replay: Replay, hooks: EvalHooks): Promise<Scored[]> {
  const answers = replayOf(replay);
  const provider = hooks.replayProvider(answers as ReadonlyMap<string, RecordedAnswer>);
  const scored: Scored[] = [];
  for (const set of sets) {
    for (const question of set.questions) {
      const recorded = answers.has(question.wording) ? await hooks.classify(set.source, provider, 'replay', question.wording) : undefined;
      scored.push(scoredOf(`${set.label}/${question.id}`, question, recorded));
    }
  }
  return scored;
}
