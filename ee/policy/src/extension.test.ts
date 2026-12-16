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
    const policy = extension.policyProvider?.();
    const principal = { id: '00000000-0000-4000-8000-000000000001', displayName: 'A', role: 'viewer' as const, grantsVersion: 0, grants: [{ sourceId: 's', viewSensitive: false }] };
    expect(await policy?.authorizeSource({ principal, sourceId: 's' })).toEqual({ allowed: true });
    expect(await policy?.authorizeSource({ principal, sourceId: 'other' })).toEqual({ allowed: false, reason: 'no-grant' });
  });
});
