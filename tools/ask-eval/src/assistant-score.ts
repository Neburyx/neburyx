import { readAssistantRoute } from '@neburyx/contracts';
import { scoreCase, type CaseLabel, type CaseScore, type Comparator, type Observation } from '@neburyx-kit/evals';
import type { RecordedAnswer, RouteOutcome } from './hooks.js';
import { unitsOf, type AssistantExpect, type AssistantSet } from './assistant-questions.js';
import { inputOf, requestsOf, type Hooks } from './assistant-replay.js';
import { replayOf, type Replay } from './replay-file.js';
import type { Scored } from './score.js';

/** A scored message or turn; a refusal keeps the cause it expected, so that the report can count each cause. */
export interface AssistantScored extends Scored {
  readonly refusalCause?: string;
  /** What the first reply of the router was; absent when the request has no recorded first reply. */
  readonly first?: FirstReply;
  /** The router's calls for this request: 1, or 2 when the first reply was not a route. */
  readonly calls?: number;
  /** The router ended without a route after its repeat. */
  readonly unplaced?: boolean;
  /** The router took the route of its first reply: a route, in one call. */
  readonly routedOnFirst?: boolean;
}

/** The kinds of first reply: a bare route; a route with text before or after it; a reply with no route in it; a route the turn did not accept (a clarification of elements not in the context); a failed or refused call. */
export type FirstReply = 'bare' | 'text-around' | 'wrong-form' | 'did-not-fit' | 'failed';

/** The route object inside a reply that holds text around it: from its first brace to its last. */
function recoverable(text: string): boolean {
  const open = text.indexOf('{');
  const close = text.lastIndexOf('}');
  return open >= 0 && close > open && readAssistantRoute(text.slice(open, close + 1)).ok;
}

/** What a first reply was, from its recorded text and whether the router needed a second call. */
function firstOf(answer: RecordedAnswer | undefined, calls: number): FirstReply | undefined {
  if (answer === undefined) return undefined;
  if (!('reply' in answer)) return 'failed';
  if (readAssistantRoute(answer.reply).ok) return calls > 1 ? 'did-not-fit' : 'bare';
  return recoverable(answer.reply) ? 'text-around' : 'wrong-form';
}

const sameValues = (left: Readonly<Record<string, string | number | boolean>>, right: Readonly<Record<string, string>>): boolean => {
  const names = Object.keys(left);
  return names.length === Object.keys(right).length && names.every((name) => right[name] === left[name]);
};

/** The values a reply gives for each role: the typed ones, and for each role it named by a key of the context the stable id that key stood for in this turn; a key the context does not hold gives no value. */
function valuesOf(entities: Readonly<Record<string, string | number | boolean>>, elements: Readonly<Record<string, string>> | undefined, keys: Readonly<Record<string, string>>): Readonly<Record<string, string | number | boolean>> | undefined {
  const resolved: Record<string, string | number | boolean> = { ...entities };
  for (const [role, key] of Object.entries(elements ?? {})) {
    const stableId = keys[key];
    if (stableId === undefined) return undefined;
    resolved[role] = stableId;
  }
  return resolved;
}

/** Whether two lists name the same types, whatever the order and the case. */
const sameNames = (left: readonly string[], right: readonly string[]): boolean => {
  const lower = (names: readonly string[]): string => JSON.stringify([...new Set(names.map((name) => name.trim().toLowerCase()))].sort());
  return lower(left) === lower(right);
};

type Entities = Readonly<Record<string, string | number | boolean>>;
type Seen =
  | { readonly route: 'view'; readonly form: string; types: string[] }
  | { readonly route: 'meaning'; types: string[] }
  | { readonly route: 'ask'; readonly intent: string; readonly entities: Entities | null }
  | { readonly route: 'clarify'; readonly intent: string; readonly role: string; readonly entities: Entities | null; candidates: (string | null)[] };
type Wanted =
  | { readonly route: 'view'; readonly form: string; types: string[] }
  | { readonly route: 'meaning'; types: string[] }
  | { readonly route: 'ask'; readonly intent: string; readonly entities: Readonly<Record<string, string>> }
  | { readonly route: 'clarify'; readonly intent: string; readonly role: string; readonly entities: Readonly<Record<string, string>>; candidates: string[] };

/** What a unit expects, as the library's label: a refusal with its cause, or the route with what is compared of it (a view question's elements are not compared, as before). */
function labelOf(name: string, expect: AssistantExpect): CaseLabel {
  if (expect.route === 'refuse') return { caseId: name, expect: { kind: 'refusal', causes: [expect.cause] } };
  const value: Wanted =
    expect.route === 'view'
      ? { route: 'view', form: expect.form ?? 'sentences', types: [...(expect.types ?? [])] }
      : expect.route === 'meaning'
        ? { route: 'meaning', types: [...expect.types] }
        : expect.route === 'ask'
          ? { route: 'ask', intent: expect.intent, entities: expect.entities }
          : { route: 'clarify', intent: expect.intent, role: expect.role, entities: expect.entities, candidates: expect.candidates.map((candidate) => candidate.stableId) };
  return { caseId: name, expect: { kind: 'value', value } };
}

/** What the router did, as the library's observation: a refusal with its cause, the route with what is compared of it, or a failure whose cause is `unplaced` (the router ended without a route) or `failed`. */
function observationOf(outcome: RouteOutcome): Observation {
  if (outcome.status === 'unplaced') return { status: 'failed', cause: 'unplaced' };
  if (outcome.status !== 'routed') return { status: 'failed', cause: 'failed' };
  const { reply } = outcome;
  if (reply.route === 'refuse') return { status: 'refused', cause: reply.cause };
  const seen: Seen =
    reply.route === 'view'
      ? { route: 'view', form: reply.form ?? 'sentences', types: [...(reply.types ?? [])] }
      : reply.route === 'meaning'
        ? { route: 'meaning', types: [...reply.types] }
        : reply.route === 'ask'
          ? { route: 'ask', intent: reply.intent, entities: valuesOf(reply.entities, reply.elements, outcome.keys) ?? null }
          : { route: 'clarify', intent: reply.intent, role: reply.role, entities: valuesOf(reply.entities, reply.elements, outcome.keys) ?? null, candidates: reply.candidates.map((key) => outcome.keys[key] ?? null) };
  return { status: 'answered', value: seen };
}

/** The causes of a miss are the product's: the route, then for each route what it names. */
const causeOf: Comparator = (expectation, observation) => {
  if (observation.status === 'refused') return expectation.kind === 'refusal' ? ((expectation.causes ?? []).includes(observation.cause) ? undefined : 'wrong-cause') : 'wrong-route';
  if (observation.status !== 'answered' || expectation.kind !== 'value') return observation.status === 'answered' ? 'wrong-route' : 'wrong-kind';
  const wanted = expectation.value as Wanted;
  const seen = observation.value as Seen;
  if (seen.route !== wanted.route) return 'wrong-route';
  if (seen.route === 'meaning' && wanted.route === 'meaning') return sameNames(seen.types, wanted.types) ? undefined : 'wrong-types';
  if (seen.route === 'view' && wanted.route === 'view') {
    if (seen.form !== wanted.form) return 'wrong-form';
    return sameNames(seen.types, wanted.types) ? undefined : 'wrong-types';
  }
  if (seen.route === 'ask' && wanted.route === 'ask') {
    if (seen.intent !== wanted.intent) return 'wrong-intent';
    return seen.entities !== null && sameValues(seen.entities, wanted.entities) ? undefined : 'wrong-entities';
  }
  if (seen.route === 'clarify' && wanted.route === 'clarify') {
    if (seen.intent !== wanted.intent) return 'wrong-intent';
    if (seen.role !== wanted.role || seen.entities === null || !sameValues(seen.entities, wanted.entities)) return 'wrong-entities';
    return seen.candidates.length === wanted.candidates.length && wanted.candidates.every((id) => seen.candidates.includes(id)) ? undefined : 'wrong-candidates';
  }
  return undefined;
};

/** Scores what the router did with one unit: no outcome is `no-reply`. */
export const scoreOutcome = (name: string, expect: AssistantExpect, outcome: RouteOutcome | undefined): CaseScore => scoreCase(labelOf(name, expect), outcome === undefined ? undefined : observationOf(outcome), { compare: causeOf });

/** Scores a replay with the product's own router: a request whose first form has no recorded answer is `no-reply`; every other one is the router's reading of the recorded replies, with its single repeat. */
export async function scoreAssistantReplay(sets: readonly AssistantSet[], replay: Replay, hooks: Hooks): Promise<AssistantScored[]> {
  const answers = replayOf(replay);
  const provider = hooks.replayProvider(answers as ReadonlyMap<string, RecordedAnswer>);
  const requests = await requestsOf(sets, hooks);
  const scored: AssistantScored[] = [];
  for (const unit of unitsOf(sets)) {
    const first = requests.get(unit.name)?.first;
    const refusalCause = unit.expect.route === 'refuse' ? { refusalCause: unit.expect.cause } : {};
    const expect = unit.expect.route === 'refuse' ? ('refuse' as const) : ('plan' as const);
    if (first === undefined || !answers.has(first)) {
      scored.push({ name: unit.name, expect, miss: 'no-reply', unsupported: false, score: scoreOutcome(unit.name, unit.expect, undefined), ...refusalCause });
      continue;
    }
    const outcome = await hooks.routeMessage(unit.set.source, provider, 'replay', inputOf(unit));
    const score = scoreOutcome(unit.name, unit.expect, outcome);
    const miss = score.verdict === 'miss' ? score.cause : undefined;
    const calls = 'calls' in outcome ? outcome.calls : 1;
    const kind = firstOf(answers.get(first), calls);
    scored.push({ name: unit.name, expect, ...(miss === undefined ? {} : { miss }), unsupported: false, score, ...refusalCause, calls, ...(kind === undefined ? {} : { first: kind }), ...(outcome.status === 'unplaced' ? { unplaced: true } : {}), ...(outcome.status === 'routed' && outcome.calls === 1 ? { routedOnFirst: true } : {}) });
  }
  return scored;
}
