import type { PolicyDecision, PolicyProvider } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import { sourceViewOf, type SourceView } from '../gate/source-view.js';
import { sourceDecisionOf, type DeclaredTypesOf } from '../identity/source-decision.js';
import type { MappingModel } from '../mapping/model.js';
import { restrictionOf } from '../mapping/narrow.js';
import type { Principal } from '../seams/seams.js';

/** What the policy cannot answer is a failure of the server, whatever it threw: an error must not choose the status of the answer. */
export async function policyAnswer<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch {
    throw new AppError('INTERNAL_ERROR');
  }
}

type ReadableDecision = Extract<PolicyDecision, { allowed: true }>;

/**
 * The sources a list may name, each with the decision on it: those the mapping holds and the policy allows. A policy that cannot answer is an error and never an empty list, so that an empty list always says that nothing is
 * readable.
 */
async function decidedSources(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf: DeclaredTypesOf | undefined) {
  const decided = await Promise.all(mapping.sources.map(async (source) => ({ source, decision: await policyAnswer(() => sourceDecisionOf(policy, { principal, sourceId: source.id }, declaredTypesOf)) })));
  if (decided.some(({ decision }) => !decision.allowed && decision.reason === 'policy-unavailable')) throw new AppError('INTERNAL_ERROR');
  return decided.flatMap(({ source, decision }) => (decision.allowed ? [{ source, decision }] : []));
}

/** The decision on each source of `decidedSources`, by its id. */
export async function readableSources(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf?: DeclaredTypesOf): Promise<ReadonlyMap<string, ReadableDecision>> {
  return new Map((await decidedSources(policy, mapping, principal, declaredTypesOf)).map(({ source, decision }) => [source.id, decision]));
}

/** Each source of `decidedSources` as the person may be told of it, by its id. */
export async function listableViews(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf?: DeclaredTypesOf): Promise<ReadonlyMap<string, SourceView>> {
  return new Map((await decidedSources(policy, mapping, principal, declaredTypesOf)).map(({ source, decision }) => [source.id, sourceViewOf(source, restrictionOf(decision))]));
}

/**
 * The source as the person may be told of it: what it is made of is theirs to know as far as their decision goes. A source the mapping does not hold and one the policy refuses are the same no, and nothing is read, so nothing is recorded.
 */
export async function describedView(policy: PolicyProvider, mapping: MappingModel, principal: Principal, sourceId: string, declaredTypesOf?: DeclaredTypesOf): Promise<SourceView | undefined> {
  const source = mapping.sources.find(({ id }) => id === sourceId);
  // asked for an ID the mapping does not hold too, so that a policy that fails answers both alike
  const decision = await policyAnswer(() => sourceDecisionOf(policy, { principal, sourceId }, declaredTypesOf));
  return source !== undefined && decision.allowed ? sourceViewOf(source, restrictionOf(decision)) : undefined;
}
