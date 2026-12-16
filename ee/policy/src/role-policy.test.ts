import { CAPABILITIES, rolePolicyDecisionSchema, type Capability, type ResolvedPrincipal } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createRolePolicy } from './role-policy.js';

type Role = NonNullable<ResolvedPrincipal['role']>;

function person(role: ResolvedPrincipal['role']): ResolvedPrincipal {
  return { id: '00000000-0000-4000-8000-000000000001', displayName: 'A', role };
}

const ROLES = ['administrator', 'investigator', 'viewer'] as const;

const TABLE: Record<Role, Record<Capability, boolean>> = {
  administrator: { explore: true, save: true, export: true, ai: true, viewSensitive: true, manageUsers: true },
  investigator: { explore: true, save: true, export: true, ai: true, viewSensitive: false, manageUsers: false },
  viewer: { explore: true, save: false, export: false, ai: false, viewSensitive: false, manageUsers: false },
};

describe('a person with no role', () => {
  const policy = createRolePolicy({ sensitiveGrantOf: () => Promise.reject(new Error('the grant is not asked of a person with no role')) });

  it('is refused for a person before anything else is read', async () => {
    expect(await policy.decidePerson?.({ principal: person(null) })).toEqual({ allowed: false, reason: 'no-role' });
  });

  it('is refused for a source before anything else is read', async () => {
    expect(await policy.authorizeSource({ principal: person(null), sourceId: 's' })).toEqual({ allowed: false, reason: 'no-role' });
  });
});

describe('the capabilities of a role', () => {
  for (const role of ROLES) {
    for (const capability of CAPABILITIES) {
      it(`${role} ${TABLE[role][capability] ? 'holds' : 'lacks'} ${capability}`, async () => {
        const decision = await createRolePolicy().decidePerson?.({ principal: person(role) });
        expect(decision?.allowed === true && decision.capabilities.includes(capability)).toBe(TABLE[role][capability]);
      });
    }
  }
});

describe('the sensitive-properties grant of an Investigator', () => {
  it('adds viewSensitive with the grant and says so', async () => {
    const decision = await createRolePolicy({ sensitiveGrantOf: () => Promise.resolve(true) }).decidePerson?.({ principal: person('investigator') });
    expect(decision).toMatchObject({ allowed: true, sensitiveGrant: true });
    expect(decision?.allowed === true && decision.capabilities).toContain('viewSensitive');
  });

  it('leaves it out without the grant', async () => {
    const decision = await createRolePolicy().decidePerson?.({ principal: person('investigator') });
    expect(decision).toMatchObject({ allowed: true, sensitiveGrant: false });
  });

  it('never widens a Viewer', async () => {
    const decision = await createRolePolicy({ sensitiveGrantOf: () => Promise.resolve(true) }).decidePerson?.({ principal: person('viewer') });
    expect(decision).toMatchObject({ allowed: true, sensitiveGrant: false, capabilities: ['explore'] });
  });
});

describe('a source of a person with a role', () => {
  it('is allowed, whichever source it is', async () => {
    const policy = createRolePolicy();
    for (const role of ['administrator', 'investigator', 'viewer'] as const) {
      expect(await policy.authorizeSource({ principal: person(role), sourceId: 'any-source' })).toEqual({ allowed: true });
    }
  });
});

describe('the policy version of a decision', () => {
  it('is the role, so a role that changes changes the version and one that changes back has the version it had', async () => {
    const policy = createRolePolicy();
    const versionOf = async (role: Role) => {
      const decision = await policy.decidePerson?.({ principal: person(role) });
      return decision?.allowed === true ? decision.policyVersion : undefined;
    };
    const before = await versionOf('viewer');
    expect(await versionOf('investigator')).not.toBe(before);
    expect(await versionOf('viewer')).toBe(before);
  });

  it('names the inputs of the decision: two people of one role decide alike and carry one version', async () => {
    const policy = createRolePolicy();
    const one = await policy.decidePerson?.({ principal: person('investigator') });
    const other = await policy.decidePerson?.({ principal: { ...person('investigator'), id: '00000000-0000-4000-8000-000000000002', displayName: 'B' } });
    expect(one).toEqual(other);
  });
});

describe('the decision of a role', () => {
  it('names no restricted type and a version that is not the Community version', async () => {
    for (const role of ['administrator', 'investigator', 'viewer'] as const) {
      const decision = await createRolePolicy().decidePerson?.({ principal: person(role) });
      expect(decision).toMatchObject({ allowed: true, restrictedEntityTypes: [], restrictedRelationshipTypes: [], policyVersion: role });
      expect(rolePolicyDecisionSchema.safeParse(decision).success).toBe(true);
    }
  });
});
