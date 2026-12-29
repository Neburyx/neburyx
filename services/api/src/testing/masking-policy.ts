import { COMMUNITY_POLICY_VERSION, communityDecision, type PersonAuthorizationRequest, type PolicyDecision } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import type { PolicyProvider } from '../seams/seams.js';

/** A policy that allows everything and masks the `pii` properties of what is read while `on` answers true; `onSources` sets the answer about a source apart from that about the person. For a signed-in person its versions name what it answers, as the application requires. */
export function maskingPolicy(on: () => boolean = () => true, onSources: () => boolean = on): PolicyProvider {
  const decided = ({ principal }: PersonAuthorizationRequest, onSource: boolean): Promise<PolicyDecision> => {
    const masked = onSource ? onSources() || on() : on();
    const person = principal.grantsVersion === undefined ? undefined : `${principal.role ?? 'investigator'}.g${principal.grantsVersion}`;
    const policyVersion = person === undefined ? COMMUNITY_POLICY_VERSION : onSource ? `${person}.s0.m${masked ? 1 : 0}` : person;
    return Promise.resolve({ ...communityDecision(), maskSensitive: masked, sensitiveGrant: false, policyVersion });
  };
  return {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: (request) => decided(request, false),
    decideSource: (request) => decided(request, true),
  };
}

/** The role policy with the reveal switched on, as the application's extension has it, and an Investigator who holds or lacks the sensitive-properties grant on `demo`. */
export const revealingPolicy = (): PolicyProvider => createRolePolicy({ reveal: true });
export const grantedOn = (viewSensitive: boolean) => ({ role: 'investigator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive }] });
