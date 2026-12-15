import { CAPABILITIES, rolePolicyDecisionSchema, type Capability, type ResolvedPrincipal } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createRolePolicy } from './role-policy.js';

type Role = NonNullable<ResolvedPrincipal['role']>;

function person(role: ResolvedPrincipal['role'], policyVersion: number | 'unread' = 3): ResolvedPrincipal {
  return { id: '00000000-0000-4000-8000-000000000001', displayName: 'A', role, ...(policyVersion === 'unread' ? {} : { policyVersion }) };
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

describe('a person whose policy version was not read', () => {
  it('is refused', async () => {
    const policy = createRolePolicy();
    expect(await policy.decidePerson?.({ principal: person('administrator', 'unread') })).toEqual({ allowed: false, reason: 'policy-unavailable' });
    expect(await policy.authorizeSource({ principal: person('administrator', 'unread'), sourceId: 's' })).toEqual({ allowed: false, reason: 'policy-unavailable' });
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

describe('the decision of a role', () => {
  it('names no restricted type and a version that is not the Community version', async () => {
    for (const role of ['administrator', 'investigator', 'viewer'] as const) {
      const decision = await createRolePolicy().decidePerson?.({ principal: person(role, 7) });
      expect(decision).toMatchObject({ allowed: true, restrictedEntityTypes: [], restrictedRelationshipTypes: [], policyVersion: 'r7' });
      expect(rolePolicyDecisionSchema.safeParse(decision).success).toBe(true);
    }
  });
});
