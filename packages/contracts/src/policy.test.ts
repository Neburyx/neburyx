import { describe, expect, it } from 'vitest';
import { roleSchema } from './me.js';
import { CAPABILITIES, allowanceOf, communityDecision, policyDecisionSchema, policyVersionSchema, rolePolicyDecisionSchema, sameAllowance, sourcePolicyVersionSchema } from './policy.js';

const allowed = { ...communityDecision(), policyVersion: 'viewer.g0' };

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
    for (const version of ['', 'r1', 'r1.g0', 'root.g0', 'Viewer.g0', 'viewer', 'viewer.g']) expect(policyDecisionSchema.safeParse({ ...allowed, policyVersion: version }).success, version).toBe(false);
  });

  it('accepts a refusal with a reason from the list', () => {
    expect(policyDecisionSchema.safeParse({ allowed: false, reason: 'no-role' }).success).toBe(true);
  });

  it('accepts restricted entity and relationship types, named separately', () => {
    const decision = { ...allowed, restrictedEntityTypes: ['Person'], restrictedRelationshipTypes: ['KNOWS'] };
    expect(policyDecisionSchema.safeParse(decision).success).toBe(true);
  });

  it('accepts the version of a role policy, which is the role and the version of the grants, and of no other text', () => {
    for (const role of roleSchema.options) for (const grants of ['g0', 'g1', 'g20']) expect(policyDecisionSchema.safeParse({ ...allowed, policyVersion: `${role}.${grants}` }).success, `${role}.${grants}`).toBe(true);
    for (const version of ['viewer.g00', 'viewer.g-1', 'viewer.g01', 'viewer.g1.g1', 'viewer.g1 ']) expect(policyVersionSchema.safeParse(version).success, version).toBe(false);
  });

  it('accepts the version of a person on one source, with the sensitive-properties grant and the masking, and no other form', () => {
    for (const version of ['viewer.g0.s0.m1', 'investigator.g3.s1.m0', 'administrator.g12.s1.m1']) expect(policyVersionSchema.safeParse(version).success, version).toBe(true);
    for (const version of ['viewer.g0.s0', 'viewer.g0.m1', 'viewer.g0.s2.m0', 'viewer.g0.m1.s0', 'viewer.g0.s0.m1.r1', 'none.s0.m0']) expect(policyVersionSchema.safeParse(version).success, version).toBe(false);
  });

  it('accepts the version of a person on a source that names the rule of what is hidden there, after the four parts and in no other place or spelling', () => {
    const rule = 'r0123456789abcdef';
    for (const version of [`viewer.g0.s0.m1.${rule}`, `administrator.g12.s1.m0.${rule}`]) {
      expect(policyVersionSchema.safeParse(version).success, version).toBe(true);
      expect(sourcePolicyVersionSchema.safeParse(version).success, version).toBe(true);
    }
    for (const version of [
      `viewer.g0.${rule}`,
      `viewer.g0.${rule}.s0.m1`,
      `viewer.g0.s0.${rule}.m1`,
      `none.${rule}`,
      'viewer.g0.s0.m1.r',
      'viewer.g0.s0.m1.r0123456789abcde',
      'viewer.g0.s0.m1.r0123456789abcdef0',
      'viewer.g0.s0.m1.r0123456789ABCDEF',
      'viewer.g0.s0.m1.r0123456789abcdeg',
      'viewer.g0.s0.m1.x0123456789abcdef',
      `viewer.g0.s0.m1${rule}`,
      `viewer.g0.s0.m1.${rule}.${rule}`,
      `viewer.g0.s0.m1.${rule} `,
    ]) {
      expect(policyVersionSchema.safeParse(version).success, version).toBe(false);
      expect(sourcePolicyVersionSchema.safeParse(version).success, version).toBe(false);
    }
  });

  it('accepts the version that names the personal marks of the source, after the part of a rule where there is one, and in no other place or spelling', () => {
    const [rule, marks] = ['r0123456789abcdef', 'pfedcba9876543210'];
    for (const version of [`viewer.g0.s0.m1.${marks}`, `administrator.g12.s1.m0.${rule}.${marks}`]) {
      expect(policyVersionSchema.safeParse(version).success, version).toBe(true);
      expect(sourcePolicyVersionSchema.safeParse(version).success, version).toBe(true);
    }
    for (const version of [
      `viewer.g0.${marks}`,
      `viewer.g0.${marks}.s0.m1`,
      `none.${marks}`,
      `viewer.g0.s0.m1.${marks}.${rule}`,
      `viewer.g0.s0.m1.${marks}.${marks}`,
      'viewer.g0.s0.m1.p',
      'viewer.g0.s0.m1.p0123456789abcde',
      'viewer.g0.s0.m1.p0123456789abcdef0',
      'viewer.g0.s0.m1.p0123456789ABCDEF',
      `viewer.g0.s0.m1${marks}`,
      `viewer.g0.s0.m1.${marks} `,
    ]) {
      expect(policyVersionSchema.safeParse(version).success, version).toBe(false);
      expect(sourcePolicyVersionSchema.safeParse(version).success, version).toBe(false);
    }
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

describe('the allowance a policy version states', () => {
  it('is every part but the count of the person\u2019s grants', () => {
    expect(allowanceOf('viewer.g12.s0.m1')).toBe('viewer.s0.m1');
    expect(allowanceOf('investigator.g0')).toBe('investigator');
    expect(allowanceOf('investigator.g3.s1.m0.r7')).toBe('investigator.s1.m0.r7');
    expect(allowanceOf('none')).toBe('none');
  });

  it.each([
    ['viewer.g1.s0.m1', 'viewer.g2.s0.m1', true],
    ['viewer.g1.s0.m1', 'investigator.g1.s0.m1', false],
    ['viewer.g1.s0.m1', 'viewer.g1.s1.m1', false],
    ['viewer.g1.s0.m1', 'viewer.g1.s0.m0', false],
    [undefined, 'viewer.g1.s0.m1', false],
    ['viewer.g1.s0.m1', undefined, false],
    [undefined, undefined, false],
    ['none', 'viewer.g1.s0.m1', false],
    [undefined, 'none', true],
    ['viewer.g1.s0.m1', 'none', true],
  ])('of what was made under %s is the one now under %s: %s', (recorded, now, same) => {
    expect(sameAllowance(recorded, now)).toBe(same);
  });
});
