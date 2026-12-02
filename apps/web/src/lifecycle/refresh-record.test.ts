import { describe, expect, it } from 'vitest';
import type { InvestigationSourceState } from '@neburyx/contracts';
import { fakeClient } from '../api/fake-client.js';
import { ID, investigationOf, shownState } from './harness.js';
import { refreshRecord } from './refresh-record.js';

const answer = (sourceState: InvestigationSourceState) => ({
  ok: true as const,
  value: { investigation: { ...investigationOf('open', 3), sourceState }, draft: { version: 1, layout: { schemaVersion: 1 as const, layout: 'force', nodes: [], edges: [], groups: [] }, queryContext: { schemaVersion: 1 as const, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } }, notes: null, basedOnViewId: null }, save: { state: 'unsaved' as const, savedAt: null }, unmapped: { nodes: [], edges: [] } },
});

describe('the record read again', () => {
  const held = () => {
    const resolvers: ((state: InvestigationSourceState) => void)[] = [];
    const client = fakeClient({ getInvestigation: () => new Promise((resolve) => void resolvers.push((state) => resolve(answer(state)))) });
    return { client, resolvers, state: shownState('open', 3) };
  };

  it('lets the latest read win when two reads of the same opening answer in reverse order', async () => {
    const { client, resolvers, state } = held();
    const older = refreshRecord(client, state, ID);
    const newer = refreshRecord(client, state, ID);
    resolvers[1]?.('available');
    expect(await newer).toBe(true);
    resolvers[0]?.('repointed');
    expect(await older).toBe(false);
    expect(state.investigation.getState().record).toMatchObject({ sourceState: 'available', readOnly: false });
  });

  it('applies both when they answer in order', async () => {
    const { client, resolvers, state } = held();
    const older = refreshRecord(client, state, ID);
    const newer = refreshRecord(client, state, ID);
    resolvers[0]?.('repointed');
    expect(await older).toBe(true);
    resolvers[1]?.('available');
    expect(await newer).toBe(true);
    expect(state.investigation.getState().record).toMatchObject({ sourceState: 'available' });
  });
});
