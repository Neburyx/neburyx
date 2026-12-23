import type { PolicyDecision, PolicyProvider } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import { sourceDecisionOf, type DeclaredTypesOf } from '../identity/source-decision.js';
import type { MappingModel } from '../mapping/model.js';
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
export async function readableSources(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf?: DeclaredTypesOf): Promise<ReadonlyMap<string, ReadableDecision>> {
  const decided = await Promise.all(mapping.sources.map(async ({ id }) => ({ id, decision: await policyAnswer(() => sourceDecisionOf(policy, { principal, sourceId: id }, declaredTypesOf)) })));
  if (decided.some(({ decision }) => !decision.allowed && decision.reason === 'policy-unavailable')) throw new AppError('INTERNAL_ERROR');
  return new Map(decided.flatMap(({ id, decision }) => (decision.allowed ? [[id, decision] as const] : [])));
}

/** The ids of `readableSources`, for a list that says nothing of the decisions. */
export async function listableSourceIds(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf?: DeclaredTypesOf): Promise<ReadonlySet<string>> {
  return new Set((await readableSources(policy, mapping, principal, declaredTypesOf)).keys());
}

/**
 * Whether the person may be told what a source is made of. A source the mapping does not hold and one the policy refuses are the same no, and nothing is read, so nothing is recorded.
 */
export async function mayDescribe(policy: PolicyProvider, mapping: MappingModel, principal: Principal, sourceId: string, declaredTypesOf?: DeclaredTypesOf): Promise<boolean> {
  return mapping.sources.some(({ id }) => id === sourceId) && (await policyAnswer(() => sourceDecisionOf(policy, { principal, sourceId }, declaredTypesOf))).allowed;
}
