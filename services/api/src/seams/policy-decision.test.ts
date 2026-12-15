import { COMMUNITY_POLICY_VERSION, CAPABILITIES, type MeResponse, policyDecisionSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { communityPolicy } from './community-seams.js';
import { personDecisionOf, type PolicyProvider } from './seams.js';

const principal: MeResponse['principal'] = { id: '00000000-0000-4000-8000-000000000001', displayName: 'A', role: null };

describe('the Community policy', () => {
  it('allows a source as before', async () => {
    expect(await communityPolicy.authorizeSource({ principal, sourceId: 's' })).toEqual({ allowed: true });
  });

  it('answers a person with every capability, no restricted type and the version none', async () => {
    const decision = await personDecisionOf(communityPolicy, { principal });
    expect(policyDecisionSchema.parse(decision)).toEqual(decision);
    expect(decision).toMatchObject({ allowed: true, capabilities: [...CAPABILITIES], restrictedEntityTypes: [], restrictedRelationshipTypes: [], policyVersion: COMMUNITY_POLICY_VERSION });
  });
});

describe('a provider that only authorizes sources', () => {
  it('is read as the Community policy for a person', async () => {
    const policy: PolicyProvider = { authorizeSource: () => Promise.resolve({ allowed: true }) };
    expect(await personDecisionOf(policy, { principal })).toMatchObject({ allowed: true, policyVersion: 'none' });
  });

  it('is asked for a person when it can answer', async () => {
    const policy: PolicyProvider = {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => Promise.resolve({ allowed: false, reason: 'no-role' }),
    };
    expect(await personDecisionOf(policy, { principal })).toEqual({ allowed: false, reason: 'no-role' });
  });
});
