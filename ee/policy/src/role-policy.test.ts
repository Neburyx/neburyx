import { allowanceOf, CAPABILITIES, ROLE_PERMISSIONS, rolePolicyDecisionSchema, type Capability, type ResolvedPrincipal, type RoleCell } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createRolePolicy } from './role-policy.js';

type Role = NonNullable<ResolvedPrincipal['role']>;

function person(role: ResolvedPrincipal['role'], grants: ResolvedPrincipal['grants'] = [{ sourceId: 'any-source', viewSensitive: false }], grantsVersion: number | 'unread' = 2): ResolvedPrincipal {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    displayName: 'A',
    role,
    ...(grantsVersion === 'unread' ? {} : { grantsVersion, grants }),
  };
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

describe('a person whose grants version was not read', () => {
  it('is refused', async () => {
    const policy = createRolePolicy();
    const principal = person('administrator', [], 'unread');
    expect(await policy.decidePerson?.({ principal })).toEqual({ allowed: false, reason: 'policy-unavailable' });
    expect(await policy.authorizeSource({ principal, sourceId: 's' })).toEqual({ allowed: false, reason: 'policy-unavailable' });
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
  const policy = createRolePolicy();

  it('is allowed for each role that holds a grant for it', async () => {
    for (const role of ROLES) expect(await policy.authorizeSource({ principal: person(role), sourceId: 'any-source' })).toEqual({ allowed: true });
  });

  it('is refused for each role, an Administrator too, that holds no grant for it', async () => {
    for (const role of ROLES) {
      expect(await policy.authorizeSource({ principal: person(role), sourceId: 'another-source' })).toEqual({ allowed: false, reason: 'no-grant' });
      expect(await policy.authorizeSource({ principal: person(role, []), sourceId: 'any-source' })).toEqual({ allowed: false, reason: 'no-grant' });
    }
  });

  it('is refused the same for a source the policy has never heard of', async () => {
    expect(await policy.authorizeSource({ principal: person('investigator'), sourceId: 'unheard-of' })).toEqual(await policy.authorizeSource({ principal: person('investigator', []), sourceId: 'any-source' }));
  });

  it('is not widened for a Viewer by a grant, and the sensitive flag of a grant is ignored', async () => {
    const principal = person('viewer', [{ sourceId: 'any-source', viewSensitive: true }]);
    expect(await policy.authorizeSource({ principal, sourceId: 'any-source' })).toEqual({ allowed: true });
    expect(await policy.decidePerson?.({ principal })).toMatchObject({ allowed: true, sensitiveGrant: false, capabilities: ['explore'] });
  });

  it('is refused as no role first for a person with no role and a grant', async () => {
    expect(await policy.authorizeSource({ principal: person(null), sourceId: 'any-source' })).toEqual({ allowed: false, reason: 'no-role' });
  });
});

describe('the policy version of a decision', () => {
  const policy = createRolePolicy();
  const versionOf = async (role: Role, grantsVersion = 2) => {
    const decision = await policy.decidePerson?.({ principal: person(role, [], grantsVersion) });
    return decision?.allowed === true ? decision.policyVersion : undefined;
  };

  it('is the role and the grants version, so a role that changes changes the version and one that changes back has the version it had', async () => {
    const before = await versionOf('viewer');
    expect(before).toBe('viewer.g2');
    expect(await versionOf('investigator')).not.toBe(before);
    expect(await versionOf('viewer')).toBe(before);
  });

  it('changes with the grants version, whatever the role', async () => {
    for (const role of ROLES) expect(await versionOf(role, 3)).not.toBe(await versionOf(role, 2));
  });

  it('names the inputs of the decision: two people of one role and one grants version decide alike', async () => {
    const one = await policy.decidePerson?.({ principal: person('investigator') });
    const other = await policy.decidePerson?.({ principal: { ...person('investigator'), id: '00000000-0000-4000-8000-000000000002', displayName: 'B' } });
    expect(one).toEqual(other);
  });
});

describe('the decision of a role', () => {
  it('names no restricted type and a version that is not the Community version', async () => {
    for (const role of ['administrator', 'investigator', 'viewer'] as const) {
      const decision = await createRolePolicy().decidePerson?.({ principal: person(role) });
      expect(decision).toMatchObject({ allowed: true, maskSensitive: true, restrictedEntityTypes: [], restrictedRelationshipTypes: [], policyVersion: `${role}.g2` });
      expect(rolePolicyDecisionSchema.safeParse(decision).success).toBe(true);
    }
  });
});

describe('the decision of a person on a source', () => {
  const policy = createRolePolicy();
  const on = async (role: ResolvedPrincipal['role'], grants: ResolvedPrincipal['grants'], grantsVersion = 2, sourceId = 'any-source') => policy.decideSource?.({ principal: person(role, grants, grantsVersion), sourceId });
  const grant = (viewSensitive: boolean) => [{ sourceId: 'any-source', viewSensitive }];

  it.each([
    ['administrator', false, true],
    ['administrator', true, true],
    ['investigator', false, false],
    ['investigator', true, true],
    ['viewer', false, false],
    ['viewer', true, false],
  ] as const)('%s with a grant whose sensitive flag is %s holds the sensitive-properties grant %s', async (role, flag, held) => {
    const decision = await on(role, grant(flag));
    expect(decision).toMatchObject({ allowed: true, sensitiveGrant: held, maskSensitive: true, policyVersion: `${role}.g2.s${held ? 1 : 0}.m1` });
    expect(decision?.allowed === true && decision.capabilities.includes('viewSensitive')).toBe(held);
    expect(rolePolicyDecisionSchema.safeParse(decision).success).toBe(true);
  });

  it('refuses a person with no grant for the source, with no version', async () => {
    for (const role of ROLES) expect(await on(role, grant(true), 2, 'another-source')).toEqual({ allowed: false, reason: 'no-grant' });
  });

  it('refuses a person with no role, and one whose grants were not read', async () => {
    expect(await on(null, grant(true))).toEqual({ allowed: false, reason: 'no-role' });
    expect(await policy.decideSource?.({ principal: person('viewer', [], 'unread'), sourceId: 'any-source' })).toEqual({ allowed: false, reason: 'policy-unavailable' });
  });

  it('gives two people of one role and grants counter different versions when their sensitive-properties grants differ', async () => {
    const versions = async (flag: boolean) => {
      const decision = await on('investigator', grant(flag));
      return decision?.allowed === true ? decision.policyVersion : undefined;
    };
    expect(await versions(true)).not.toBe(await versions(false));
    expect(await versions(true)).toBe('investigator.g2.s1.m1');
  });

  it('gives a role changed and changed back the version it had, and a grant added and removed again another one', async () => {
    const version = async (role: Role, grantsVersion: number) => {
      const decision = await on(role, grant(false), grantsVersion);
      return decision?.allowed === true ? decision.policyVersion : undefined;
    };
    const before = await version('viewer', 2);
    expect(await version('investigator', 2)).not.toBe(before);
    expect(await version('viewer', 2)).toBe(before);
    expect(await version('viewer', 4)).not.toBe(before);
  });
});

describe('the allowance a decision on a source gives, which is every part of its version but the grants counter', () => {
  const allowance = async (role: Role, viewSensitive: boolean, grantsVersion = 2) => {
    const decision = await createRolePolicy().decideSource?.({ principal: person(role, [{ sourceId: 'any-source', viewSensitive }], grantsVersion), sourceId: 'any-source' });
    if (decision?.allowed !== true) throw new Error('the grant allows the source');
    return [allowanceOf(decision.policyVersion), decision.maskSensitive, decision.restrictedEntityTypes, decision.restrictedRelationshipTypes];
  };

  it('is the same after the grants counter alone changes', async () => {
    for (const role of ROLES) expect(await allowance(role, false, 7)).toEqual(await allowance(role, false));
  });

  it('is another after the role or the sensitive-properties grant changes', async () => {
    expect(await allowance('viewer', false)).not.toEqual(await allowance('investigator', false));
    expect(await allowance('investigator', true)).not.toEqual(await allowance('investigator', false));
  });
});

describe('the types a mapping hides from a role', () => {
  const hidden = { entityTypes: ['node_b', 'node_c'], relationshipTypes: ['LINKS'] };
  const ruled = createRolePolicy({ typeRestrictionsOf: (sourceId, role) => (sourceId === 'one' && role === 'viewer' ? hidden : undefined) });
  const plain = createRolePolicy();
  const both = [{ sourceId: 'one', viewSensitive: false }, { sourceId: 'two', viewSensitive: false }];

  it('are what the decision of that role on that source restricts', async () => {
    const decision = await ruled.decideSource?.({ principal: person('viewer', both), sourceId: 'one' });
    expect(decision).toMatchObject({ allowed: true, restrictedEntityTypes: ['node_b', 'node_c'], restrictedRelationshipTypes: ['LINKS'] });
  });

  it.each([
    ['another role', 'investigator', 'one'],
    ['another source', 'viewer', 'two'],
  ] as const)('leave the decision of %s field for field as with no rule', async (_name, role, sourceId) => {
    const principal = person(role, both);
    expect(await ruled.decideSource?.({ principal, sourceId })).toEqual(await plain.decideSource?.({ principal, sourceId }));
  });

  it('change no decision about the person alone, and no refusal', async () => {
    const principal = person('viewer', both);
    expect(await ruled.decidePerson?.({ principal })).toEqual(await plain.decidePerson?.({ principal }));
    expect(await ruled.decideSource?.({ principal: person('viewer', []), sourceId: 'one' })).toEqual({ allowed: false, reason: 'no-grant' });
  });

  it('are said to be enforced only by a policy that was given them', () => {
    expect(ruled.enforcesTypeRules).toBe(true);
    expect(plain).not.toHaveProperty('enforcesTypeRules');
  });
});

describe('the permissions table of the Users page', () => {
  it('says for each role what this policy grants', async () => {
    for (const { capability, ...cells } of ROLE_PERMISSIONS) {
      for (const [role, cell] of Object.entries(cells) as [Role, RoleCell][]) {
        const held = async (granted: boolean): Promise<boolean> => {
          const decision = await createRolePolicy({ sensitiveGrantOf: () => Promise.resolve(granted) }).decidePerson?.({ principal: person(role) });
          return decision?.allowed === true && decision.capabilities.includes(capability);
        };
        expect({ capability, role, without: await held(false), with: await held(true) }).toEqual({ capability, role, without: cell === 'yes', with: cell !== 'no' });
      }
    }
  });

  it('says for each role what this policy grants on a source the person holds', async () => {
    for (const { capability, ...cells } of ROLE_PERMISSIONS) {
      for (const [role, cell] of Object.entries(cells) as [Role, RoleCell][]) {
        const held = async (viewSensitive: boolean): Promise<boolean> => {
          const decision = await createRolePolicy().decideSource?.({ principal: person(role, [{ sourceId: 'one', viewSensitive }]), sourceId: 'one' });
          return decision?.allowed === true && decision.capabilities.includes(capability);
        };
        expect({ capability, role, without: await held(false), with: await held(true) }).toEqual({ capability, role, without: cell === 'yes', with: cell !== 'no' });
      }
    }
  });

  it('leaves out only the AI capability', () => {
    expect([...ROLE_PERMISSIONS.map((row) => row.capability), 'ai'].sort()).toEqual([...CAPABILITIES].sort());
  });
});
