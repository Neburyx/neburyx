import { describe, expect, it } from 'vitest';
import { createPolicyExtension } from './extension.js';

describe('the policy extension', () => {
  it('gives a role policy and nothing else to mount', async () => {
    const extension = createPolicyExtension();
    expect(extension.routeGroups).toEqual([]);
    expect(extension.migrationsDirectory).toBeUndefined();
    expect(extension.commands).toBeUndefined();
    expect(extension.openStores).toBeUndefined();
    const policy = extension.policyProvider?.();
    expect(await policy?.authorizeSource({ principal: { id: '00000000-0000-4000-8000-000000000001', displayName: 'A', role: 'viewer', policyVersion: 1 }, sourceId: 's' })).toEqual({ allowed: true });
  });
});
