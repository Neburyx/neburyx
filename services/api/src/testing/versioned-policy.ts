import { communityDecision, type PolicyDecision } from '@neburyx/contracts';
import type { PolicyProvider } from '../seams/seams.js';

/** A policy whose person holds a grants counter the test moves. Nothing is restricted or masked, so only the version of the decision differs. The counter is read once for each decision, with the person's. */
export function versionedPolicy(grantsVersion: () => number, allowed: () => boolean = () => true): PolicyProvider {
  let read = 0;
  const decided = (suffix: string): Promise<PolicyDecision> => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: `investigator.g${read}${suffix}` });
  return {
    authorizeSource: () => Promise.resolve(allowed() ? { allowed: true } : { allowed: false, reason: 'no' }),
    decidePerson: () => {
      read = grantsVersion();
      return decided('');
    },
    decideSource: () => (allowed() ? decided('.s0.m0') : Promise.resolve({ allowed: false, reason: 'no-grant' })),
  };
}
