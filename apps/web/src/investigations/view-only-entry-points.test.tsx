import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { EntityLookupRequest, MeResponse, OpenInvestigationRequest } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { me, renderApp, source } from '../test-utils.js';
import { deepLinkPath } from './deep-link.js';
import { LINK_NOT_FOUND_TITLE, LINK_UNKNOWN_TYPE_TITLE, PROMPT_LABELS, PROMPT_MASKED_VALUE, PROMPT_NOT_FOUND } from './messages.js';
import { INVESTIGATION_A, investigationOf, knowing, listOf, nodeOf, openedOf } from './test-data.js';

const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1', { caseRef: 'CASE-1' }), node: nodeOf('source-a', 'kind-a', 'A-1') };
const LINK = deepLinkPath({ sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1', caseRef: 'CASE-1' });
const refused = (code: 'NOT_FOUND' | 'INVALID_REQUEST'): ApiFailure => ({ code, message: 'refused', retryable: false, traceId: 'trace-1' });

function rig(capabilities: MeResponse['capabilities'], overrides: Partial<ApiClient> = {}) {
  const lookups: EntityLookupRequest[] = [];
  const opens: OpenInvestigationRequest[] = [];
  const base = knowing([A], {
    getMe: async () => ({ ok: true, value: me({ capabilities }) }),
    getSources: async () => ({ ok: true, value: { items: [source('source-a', { demoCase: { entityType: 'kind-a', stableId: 'A-1', caseRef: 'CASE-1' } })], nextCursor: null } }),
    lookupEntity: async (request) => {
      lookups.push(request);
      return { ok: true, value: A.node };
    },
    openInvestigation: async (request) => {
      opens.push(request);
      return { ok: true, value: openedOf(A.investigation, A.node) };
    },
    ...overrides,
  });
  return { client: base.client, lookups, opens };
}

const VIEWER: MeResponse['capabilities'] = ['explore'];
const nothingSaved = async () => {
  expect(await screen.findByText('Not saved · Viewer')).toBeDefined();
  expect(screen.getByRole('heading', { level: 1, name: 'kind-a A-1' })).toBeDefined();
  expect(screen.getByText('CASE-1')).toBeDefined();
};

async function typeParts(client: ApiClient) {
  const view = renderApp('/dev/open-link', client);
  const user = userEvent.setup();
  const form = await screen.findByRole('form', { name: PROMPT_LABELS.partsForm });
  await user.type(within(form).getByLabelText(PROMPT_LABELS.source), 'source-a');
  await user.type(within(form).getByLabelText(PROMPT_LABELS.entityType), 'kind-a');
  await user.type(within(form).getByLabelText(PROMPT_LABELS.stableId), 'A-1');
  await user.type(within(form).getByLabelText(PROMPT_LABELS.caseRef), 'CASE-1');
  await user.click(within(form).getByRole('button', { name: 'Open' }));
  return view;
}

describe('every way of opening an entity, for a person who can save nothing', () => {
  it('opens a followed link unsaved, with its case reference', async () => {
    const { client, lookups, opens } = rig(VIEWER);
    const view = renderApp(LINK, client);
    await nothingSaved();
    expect(view.router.state.location.pathname).toBe('/explore');
    expect(lookups).toEqual([{ sourceId: 'source-a', mask: false, ref: { entityType: 'kind-a', stableId: 'A-1' } }]);
    expect(opens).toEqual([]);
  });

  it('opens typed parts unsaved, sending the value in the body of the lookup', async () => {
    const { client, lookups, opens } = rig(VIEWER);
    const view = await typeParts(client);
    await nothingSaved();
    expect(view.router.state.location.pathname).toBe('/explore');
    expect(lookups).toEqual([{ sourceId: 'source-a', mask: false, value: { entityType: 'kind-a', value: 'A-1' } }]);
    expect(opens).toEqual([]);
  });

  it('opens the demo case unsaved', async () => {
    const { client, opens } = rig(VIEWER, { listInvestigations: async () => ({ ok: true, value: listOf([]) }) });
    renderApp('/', client);
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Open (the )?demo case/ }));
    await nothingSaved();
    expect(opens).toEqual([]);
  });

  it('shows nothing when the answer is of another source', async () => {
    const { client, opens } = rig(VIEWER, { lookupEntity: async () => ({ ok: false, failure: { code: 'SCHEMA_MISMATCH' } }) });
    renderApp(LINK, client);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.queryByText('Not saved · Viewer')).toBeNull();
    expect(opens).toEqual([]);
  });

  it.each([
    ['NOT_FOUND', LINK_NOT_FOUND_TITLE],
    ['INVALID_REQUEST', LINK_UNKNOWN_TYPE_TITLE],
  ] as const)('says of a followed link answered %s what it says to anyone', async (code, title) => {
    const { client } = rig(VIEWER, { lookupEntity: async () => ({ ok: false, failure: refused(code) }) });
    renderApp(LINK, client);
    expect(await screen.findByRole('heading', { name: title })).toBeDefined();
  });

  it('says that the entity of typed parts is not in the source', async () => {
    const { client } = rig(VIEWER, { lookupEntity: async () => ({ ok: false, failure: refused('NOT_FOUND') }) });
    await typeParts(client);
    expect(await screen.findByText(PROMPT_NOT_FOUND)).toBeDefined();
  });

  it('says that a personal-data value cannot be opened with masking on', async () => {
    const { client } = rig(VIEWER, { lookupEntity: async () => ({ ok: false, failure: refused('INVALID_REQUEST') }) });
    const view = renderApp('/dev/open-link', client);
    view.state.setMask(true);
    const user = userEvent.setup();
    const form = await screen.findByRole('form', { name: PROMPT_LABELS.partsForm });
    await user.type(within(form).getByLabelText(PROMPT_LABELS.source), 'source-a');
    await user.type(within(form).getByLabelText(PROMPT_LABELS.entityType), 'kind-a');
    await user.type(within(form).getByLabelText(PROMPT_LABELS.stableId), 'A-1');
    await user.click(within(form).getByRole('button', { name: 'Open' }));
    expect(await screen.findByText(PROMPT_MASKED_VALUE)).toBeDefined();
  });

  it('opens an investigation as before for a person who can save', async () => {
    const { client, lookups, opens } = rig(['explore', 'save', 'export', 'ai']);
    const view = renderApp(LINK, client);
    await waitFor(() => expect(view.router.state.location.pathname).toBe(`/explore/${INVESTIGATION_A}`));
    expect(opens).toHaveLength(1);
    expect(lookups).toEqual([]);
  });
});
