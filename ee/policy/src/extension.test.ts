import { describe, expect, it } from 'vitest';
import { createPolicyExtension } from './extension.js';

describe('the policy extension', () => {
  it('gives a role policy, the three grant commands and the saved limits once its store is open, and no route or migration', async () => {
    const extension = createPolicyExtension();
    expect(extension.routeGroups).toEqual([]);
    expect(extension.migrationsDirectory).toBeUndefined();
    expect(extension.commands?.map((command) => command.name)).toEqual(['grant', 'revoke', 'grants']);
    expect(extension.commands?.every((command) => command.needsDeployment === true)).toBe(true);
    expect(extension.sourceLimits?.()).toBeUndefined();
    const stores = await extension.openStores?.({ databaseUrl: 'postgres://synthetic@127.0.0.1:1/none', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => 'synthetic-id', onConnectionError: () => undefined });
    expect(extension.sourceLimits?.()).toBeDefined();
    await stores?.close();
    expect(extension.sourceLimits?.()).toBeUndefined();
    expect(Object.keys(extension.personGrants ?? {}).sort()).toEqual(['read', 'save']);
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
