import type { PolicyDecision, PolicyProvider } from '@neburyx/contracts';
import { AppError, RulesRefusal, UnrecordedRules, UnreadSourceRules } from '../errors.js';
import { sourceViewOf, type SourceView } from '../gate/source-view.js';
import { readingTogether, sourceDecisionOf, withoutRulesRecord, type DeclaredTypesOf } from '../identity/source-decision.js';
import type { MappingModel } from '../mapping/model.js';
import { restrictionOf } from '../mapping/narrow.js';
import type { Principal } from '../seams/seams.js';

/** What the policy cannot answer is a failure of the server, whatever it threw: an error must not choose the status of the answer. */
export async function policyAnswer<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (error instanceof RulesRefusal) throw error;
    throw new AppError('INTERNAL_ERROR');
  }
}

type ReadableDecision = Extract<PolicyDecision, { allowed: true }>;

/** For a source the policy allows the person and this process may not serve by its rules, there is no decision to make anything of. */
function unrecorded(error: unknown): 'unrecorded' {
  if (!(error instanceof UnrecordedRules || error instanceof UnreadSourceRules)) throw error;
  return 'unrecorded';
}

const UNDECIDED: PolicyDecision = { allowed: false, reason: 'policy-unavailable' };

// a policy that throws has made no decision, as one that says it cannot; a refusal by the type rules is not the policy's and stays itself
const askEach = (policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf: DeclaredTypesOf | undefined) =>
  Promise.all(
    mapping.sources.map(async (source) => ({
      source,
      decision: await sourceDecisionOf(policy, { principal, sourceId: source.id }, declaredTypesOf).catch((error: unknown) => (error instanceof RulesRefusal ? unrecorded(error) : UNDECIDED)),
    })),
  );

const undecided = (decision: PolicyDecision | 'unrecorded'): boolean => decision !== 'unrecorded' && !decision.allowed && decision.reason === 'policy-unavailable';

/**
 * The sources a list may name, each with the decision on it: those the mapping holds and the policy allows, and beside them those of them this process may not serve. A policy that cannot answer is an error and never an empty list, so that an empty list always says that nothing is
 * readable.
 */
async function decidedSources(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf: DeclaredTypesOf | undefined) {
  const declared = readingTogether(declaredTypesOf, mapping.sources.map((source) => source.id));
  const decided = await askEach(policy, mapping, principal, declared);
  if (decided.some(({ decision }) => undecided(decision))) throw new AppError('INTERNAL_ERROR');
  return {
    allowed: decided.flatMap(({ source, decision }) => (decision !== 'unrecorded' && decision.allowed ? [{ source, decision }] : [])),
    unserved: decided.flatMap(({ source, decision }) => (decision === 'unrecorded' ? [source.id] : [])),
  };
}

async function bornOutByRecord(declaredTypesOf: DeclaredTypesOf | undefined, sourceId: string): Promise<boolean> {
  try {
    await declaredTypesOf?.(sourceId).confirmRules?.();
    return true;
  } catch (error) {
    if (!(error instanceof RulesRefusal)) throw error;
    return false;
  }
}

interface ListedSource {
  readonly decision: ReadableDecision | undefined;
  /** Whether the record of the type rules bears out the rules this process holds for the source. */
  readonly confirmed: boolean;
}

/**
 * The sources `/v1/me` lists, each with the decision on it. One whose decision cannot be made is listed too, with none, where the person holds a grant for it, so that a page can tell what is not known now from what is no longer
 * theirs; of a source they hold no grant for, it is an error, as for every other list. A decision holds what the person may do there and nothing of the source, so a source the record does not bear out, or cannot be read for, is
 * listed too. The record is read once for all of them.
 */
export async function sourcesOfPerson(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf: DeclaredTypesOf | undefined): Promise<ReadonlyMap<string, ListedSource>> {
  const decided = await askEach(policy, mapping, principal, withoutRulesRecord(declaredTypesOf));
  const granted = new Set(principal.grants?.map((grant) => grant.sourceId));
  if (decided.some(({ source, decision }) => undecided(decision) && !granted.has(source.id))) throw new AppError('INTERNAL_ERROR');
  const listed = decided.flatMap(({ source, decision }): { id: string; decision: ReadableDecision | undefined }[] => {
    if (decision !== 'unrecorded' && decision.allowed) return [{ id: source.id, decision }];
    return undecided(decision) ? [{ id: source.id, decision: undefined }] : [];
  });
  const declared = readingTogether(declaredTypesOf, listed.map(({ id }) => id));
  return new Map(await Promise.all(listed.map(async ({ id, decision }) => [id, { decision, confirmed: await bornOutByRecord(declared, id) }] as const)));
}

/** Each source of `decidedSources` as the person may be told of it, by its id; of one this process may not serve there is no view, only its id in `unserved`. */
export async function listableViews(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf: DeclaredTypesOf | undefined): Promise<{ readonly views: ReadonlyMap<string, SourceView>; readonly unserved: ReadonlySet<string> }> {
  const { allowed, unserved } = await decidedSources(policy, mapping, principal, declaredTypesOf);
  return { views: new Map(allowed.map(({ source, decision }) => [source.id, sourceViewOf(source, restrictionOf(decision))])), unserved: new Set(unserved) };
}

/**
 * The source as the person may be told of it: what it is made of is theirs to know as far as their decision goes. A source the mapping does not hold and one the policy refuses are the same no, and nothing is read, so nothing is recorded.
 */
export async function describedSource(policy: PolicyProvider, mapping: MappingModel, principal: Principal, sourceId: string, declaredTypesOf: DeclaredTypesOf | undefined): Promise<{ readonly view: SourceView | undefined; readonly policyUnavailable: boolean }> {
  const source = mapping.sources.find(({ id }) => id === sourceId);
  // asked for an ID the mapping does not hold too, so that a policy that fails answers both alike
  const decision = await policyAnswer(() => sourceDecisionOf(policy, { principal, sourceId }, declaredTypesOf));
  return { view: source !== undefined && decision.allowed ? sourceViewOf(source, restrictionOf(decision)) : undefined, policyUnavailable: !decision.allowed && decision.reason === 'policy-unavailable' };
}

/** `describedSource`, for a caller that records nothing of its no. */
export async function describedView(policy: PolicyProvider, mapping: MappingModel, principal: Principal, sourceId: string, declaredTypesOf?: DeclaredTypesOf): Promise<SourceView | undefined> {
  return (await describedSource(policy, mapping, principal, sourceId, declaredTypesOf)).view;
}
