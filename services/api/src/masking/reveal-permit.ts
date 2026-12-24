import type { PolicyDecision } from '@neburyx/contracts';
import type { Principal } from '../seams/seams.js';

/** The one source and policy version a stored reveal covers. */
interface Permit {
  readonly sourceId: string;
  readonly policyVersion: string;
}

// keyed on the object, so that a permit is never serialized and is lost, to a masked read, when the person is copied or read again
const permits = new WeakMap<Principal, Permit>();

/** The person, as one who may read this source without the mask under this policy version. Call it only after the reveal is durably on record. */
export function permittedToReveal(principal: Principal, sourceId: string, policyVersion: string): Principal {
  const permitted = { ...principal };
  permits.set(permitted, { sourceId, policyVersion });
  return permitted;
}

/** Whether this person holds a reveal that is on record: of the one source of their request, since a permit is made for no other. */
export function hasRevealPermit(principal: Principal): boolean {
  return permits.has(principal);
}

/** The source of the reveal this person holds, if they hold one. */
export function revealedSourceOf(principal: Principal): string | undefined {
  return permits.get(principal)?.sourceId;
}

export function isRevealPermitted(principal: Principal, sourceId: string, policyVersion: string): boolean {
  const permit = permits.get(principal);
  return permit?.sourceId === sourceId && permit.policyVersion === policyVersion;
}

/** Whether a read of a source is given without the policy's mask: the decision lets the person reveal, the request says `mask` false in so many words, and the reveal is on record. */
export function isRevealed(decision: PolicyDecision, principal: Principal, sourceId: string, mask: boolean | undefined): boolean {
  return decision.allowed && decision.mayReveal === true && mask === false && isRevealPermitted(principal, sourceId, decision.policyVersion);
}

/** The same person read again, holding what `from` holds. Only for a reading that has shown their access to be unchanged. */
export function carryRevealPermit(from: Principal, to: Principal): Principal {
  const permit = permits.get(from);
  return permit === undefined || from.id !== to.id ? to : permittedToReveal(to, permit.sourceId, permit.policyVersion);
}
