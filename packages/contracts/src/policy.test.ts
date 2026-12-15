import { describe, expect, it } from 'vitest';
import { CAPABILITIES, communityDecision, policyDecisionSchema, rolePolicyDecisionSchema } from './policy.js';

const allowed = { ...communityDecision(), policyVersion: 'r1' };

describe('the policy decision', () => {
  it('refuses a refused decision that carries capabilities', () => {
    expect(policyDecisionSchema.safeParse({ allowed: false, reason: 'no-role', capabilities: ['explore'] }).success).toBe(false);
  });

  it('refuses a reason outside the closed list', () => {
    expect(policyDecisionSchema.safeParse({ allowed: false, reason: 'because' }).success).toBe(false);
  });

  it('refuses a capability it does not know', () => {
    expect(policyDecisionSchema.safeParse({ ...allowed, capabilities: ['explore', 'teleport'] }).success).toBe(false);
  });

  it('refuses a version of no known form', () => {
    expect(policyDecisionSchema.safeParse({ ...allowed, policyVersion: 'r0' }).success).toBe(false);
    expect(policyDecisionSchema.safeParse({ ...allowed, policyVersion: '' }).success).toBe(false);
  });

  it('accepts a refusal with a reason from the list', () => {
    expect(policyDecisionSchema.safeParse({ allowed: false, reason: 'no-role' }).success).toBe(true);
  });

  it('accepts restricted entity and relationship types, named separately', () => {
    const decision = { ...allowed, restrictedEntityTypes: ['Person'], restrictedRelationshipTypes: ['KNOWS'] };
    expect(policyDecisionSchema.safeParse(decision).success).toBe(true);
  });

  it('accepts the version of a role policy that has folded in grants', () => {
    expect(policyDecisionSchema.safeParse({ ...allowed, policyVersion: 'r4.g2' }).success).toBe(true);
  });

  it('refuses a role policy that answers with the Community version', () => {
    expect(rolePolicyDecisionSchema.safeParse(communityDecision()).success).toBe(false);
    expect(rolePolicyDecisionSchema.safeParse(allowed).success).toBe(true);
    expect(rolePolicyDecisionSchema.safeParse({ allowed: false, reason: 'no-role' }).success).toBe(true);
  });

  it('gives the Community decision every capability, no restricted type and the version none', () => {
    const decision = communityDecision();
    expect(decision.capabilities).toEqual([...CAPABILITIES]);
    expect(decision.restrictedEntityTypes).toEqual([]);
    expect(decision.restrictedRelationshipTypes).toEqual([]);
    expect(decision.policyVersion).toBe('none');
    expect(policyDecisionSchema.safeParse(decision).success).toBe(true);
  });
});
