import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { EntityLookupRequest, MeResponse, OpenInvestigationRequest } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { INVESTIGATION_A, investigationOf, knowing } from '../investigations/test-data.js';
import { me, renderApp, source } from '../test-utils.js';
import { answerOf, hit, profiled, TYPE, searchAt } from './search-test-kit.js';

const openButton = () => within(screen.getByRole('main')).getByRole('button', { name: /^Open in graph/ });

const VIEWER: MeResponse['capabilities'] = ['explore'];
const account = { investigation: investigationOf(INVESTIGATION_A, 'demo', TYPE, 'AC-1'), node: hit('demo', 'AC-1') };

function rig(capabilities: MeResponse['capabilities'], failure?: ApiFailure) {
  const lookups: EntityLookupRequest[] = [];
  const opens: OpenInvestigationRequest[] = [];
  const base = knowing([account], {
    getMe: async () => ({ ok: true, value: me({ capabilities }) }),
    getSources: async () => ({ ok: true, value: { items: [source('demo')], nextCursor: null } }),
    getProfile: async (sourceId) => ({ ok: true, value: profiled(sourceId) }),
    searchEntities: async (request) => ({ ok: true, value: answerOf(request.sourceId, [hit(request.sourceId, 'AC-1')]) }),
    lookupEntity: async (request) => {
      lookups.push(request);
      return failure === undefined ? { ok: true, value: hit('demo', 'AC-1') } : { ok: false, failure };
    },
  });
  const client: ApiClient = { ...base.client, openInvestigation: (request, signal) => (opens.push(request), base.client.openInvestigation(request, signal)) };
  return { client, lookups, opens };
}

async function pressOpen(client: ApiClient) {
  const view = renderApp(searchAt('demo', 'AC-1'), client);
  await screen.findByRole('heading', { level: 2, name: 'Exact ID match (1)' });
  await userEvent.setup().click(openButton());
  return view;
}

const refused = (code: 'NOT_FOUND' | 'ACCESS_DENIED'): ApiFailure => ({ code, message: 'refused', retryable: false, traceId: 'trace-1' });
const FAILURES: readonly ApiFailure[] = [refused('NOT_FOUND'), refused('ACCESS_DENIED'), { code: 'NETWORK_UNAVAILABLE' }];

describe('opening a result for a person who can save nothing', () => {
  it('reads the entity, makes no investigation and says that nothing is saved', async () => {
    const { client, lookups, opens } = rig(VIEWER);
    const view = await pressOpen(client);
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/explore'));
    expect(await screen.findByText('Your changes are not saved.')).toBeDefined();
    expect(screen.getByText('Viewers can explore, but cannot save, export or use AI features.')).toBeDefined();
    expect(screen.getByText('Not saved · Viewer')).toBeDefined();
    expect(opens).toEqual([]);
    expect(lookups).toEqual([{ sourceId: 'demo', mask: false, ref: { entityType: TYPE, stableId: 'AC-1' } }]);
    expect(view.state.investigation.getState()).toMatchObject({ id: null, sourceId: 'demo', record: { viewOnly: true, readOnly: true }, nodeRefs: [{ sourceId: 'demo', entityType: TYPE, stableId: 'AC-1' }], edgeRefs: [] });
  });

  it.each(FAILURES)('shows the failure of a lookup answered $code and stays where it was', async (failure) => {
    const { client, opens } = rig(VIEWER, failure);
    const view = await pressOpen(client);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(view.router.state.location.pathname).not.toBe('/explore');
    expect(view.state.investigation.getState().record).toBeNull();
    expect(opens).toEqual([]);
  });

  it('opens an investigation for a person who can save', async () => {
    const { client, lookups, opens } = rig(['explore', 'save', 'export', 'ai']);
    const view = await pressOpen(client);
    await waitFor(() => expect(view.router.state.location.pathname).toBe(`/explore/${INVESTIGATION_A}`));
    expect(opens).toHaveLength(1);
    expect(lookups).toEqual([]);
    expect(screen.queryByText('Not saved · Viewer')).toBeNull();
  });
});
