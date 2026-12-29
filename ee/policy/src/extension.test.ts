import { describe, expect, it } from 'vitest';
import { createPolicyExtension } from './extension.js';

describe('the policy extension', () => {
  it('gives a role policy and the three grant commands, and no route, store or migration', async () => {
    const extension = createPolicyExtension();
    expect(extension.routeGroups).toEqual([]);
    expect(extension.migrationsDirectory).toBeUndefined();
    expect(extension.commands?.map((command) => command.name)).toEqual(['grant', 'revoke', 'grants']);
    expect(extension.commands?.every((command) => command.needsDeployment === true)).toBe(true);
    expect(extension.openStores).toBeUndefined();
    const policy = extension.policyProvider?.({ typeRestrictionsOf: () => undefined });
    expect(policy?.enforcesTypeRules).toBe(true);
    const principal = { id: '00000000-0000-4000-8000-000000000001', displayName: 'A', role: 'viewer' as const, grantsVersion: 0, grants: [{ sourceId: 's', viewSensitive: false }] };
    expect(await policy?.authorizeSource({ principal, sourceId: 's' })).toEqual({ allowed: true });
    expect(await policy?.authorizeSource({ principal, sourceId: 'other' })).toEqual({ allowed: false, reason: 'no-grant' });
  });

  it.each([
    ['administrator', false, true],
    ['investigator', true, true],
    ['investigator', false, false],
    ['viewer', true, false],
  ] as const)('lets a person turn masking off only with the grant: %s, sensitive flag %s, may %s, and masked until they ask', async (role, viewSensitive, may) => {
    const policy = createPolicyExtension().policyProvider?.({ typeRestrictionsOf: () => undefined });
    const principal = { id: '00000000-0000-4000-8000-000000000001', displayName: 'A', role, grantsVersion: 1, grants: [{ sourceId: 's', viewSensitive }] };
    for (const decision of [await policy?.decidePerson?.({ principal }), await policy?.decideSource?.({ principal, sourceId: 's' })]) {
      expect(decision).toMatchObject({ allowed: true, maskSensitive: true, mayReveal: may });
    }
  });
});
