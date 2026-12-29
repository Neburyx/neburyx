// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { MAX_READ_REFS, type InvestigationResponse, type ReadRefsRequest } from '@neburyx/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { renderApp } from '../test-utils.js';
import { TRY_AGAIN } from './messages.js';
import { openById } from './open-flow.js';
import { INVESTIGATION_A, investigationOf, knowing, nodeOf, readOf } from './test-data.js';

afterEach(cleanup);

const ACCESS = 'first';
const CONTEXT = { principalId: 'principal-1', mask: false, signedIn: true };
const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1'), node: nodeOf('source-a', 'kind-a', 'A-1') };

/** A draft that names `count` entities, so it is restored by reads by reference, in chunks of `MAX_READ_REFS`. */
function draftOf(count: number): InvestigationResponse['draft'] {
  const draft = readOf(A.investigation).draft;
  const nodes = Array.from({ length: count }, (_, at) => ({ t: 'kind-a', id: `A-${at + 1}` }));
  return { ...draft, layout: { ...draft.layout, nodes: nodes.map((node) => ({ ...node, pinned: false, hidden: false, groupId: null })) }, queryContext: { ...draft.queryContext, loaded: { nodes, edges: [] } } };
}

/** The investigation is answered under `ACCESS`; each batch of items under what `tagOf` gives for it, told its number from 1 and its request, and titled by that tag. */
function restoring(count: number, tagOf: (batch: number, request: ReadRefsRequest) => string) {
  const draft = draftOf(count);
  const batches: ReadRefsRequest[] = [];
  let opened = 0;
  const { client: base } = knowing([A]);
  const client: ApiClient = {
    ...base,
    getInvestigation: async () => {
      opened += 1;
      return { ok: true, value: { investigation: A.investigation, draft, save: { state: 'unsaved', savedAt: null }, access: ACCESS, reusable: true } };
    },
    readRefs: async (request) => {
      batches.push(request);
      const access = tagOf(batches.length, request);
      const nodes = (request.entities ?? []).map((ref) => nodeOf(ref.sourceId, ref.entityType, ref.stableId, `${ref.stableId} read under ${access}`));
      return { ok: true, value: { nodes, edges: [], missing: { entities: [], edges: [] }, access } };
    },
  };
  return { client, batches, opened: () => opened };
}

const titles = (state: ClientState) => state.loadedGraph().nodes.map((node) => node.display.title);
const nothingKept = (state: ClientState) => [state.loadedGraph().nodes.length, state.server.getState().results.size];

describe('a batch of items answered under another access tag than the investigation', () => {
  it.each([
    ['another access', 'other'],
    ['only the masking in force changed, which the tag holds', 'first-masked'],
  ])('discards what was read and opens once more (%s)', async (_why, answered) => {
    const served = restoring(2, (batch) => (batch === 1 ? answered : ACCESS));
    const state = createClientState();
    expect(await openById(served.client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'shown', activation: 'fresh' });
    expect([served.opened(), served.batches.length]).toEqual([2, 2]);
    expect(titles(state)).toEqual(['A-1 read under first', 'A-2 read under first']);
    expect([...state.server.getState().results.values()].flatMap((result) => result.nodes.map((node) => node.display.title))).toEqual(titles(state));
  });

  it.each([
    ['another access', 'other'],
    ['only the masking in force changed, which the tag holds', 'first-masked'],
  ])('fails when it differs a second time, drawing and caching nothing (%s)', async (_why, answered) => {
    const served = restoring(2, () => answered);
    const state = createClientState();
    expect(await openById(served.client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'failed', failure: { code: 'ACCESS_CHANGED' } });
    expect([served.opened(), served.batches.length]).toEqual([2, 2]);
    expect(nothingKept(state)).toEqual([0, 0]);
  });

  it('fails the restore where the access changed and changed back between two batches', async () => {
    // of three batches only the middle one was read under other access
    const served = restoring(2 * MAX_READ_REFS + 1, (_batch, request) => (request.entities?.[0]?.stableId === `A-${MAX_READ_REFS + 1}` ? 'other' : ACCESS));
    const state = createClientState();
    expect(await openById(served.client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'failed', failure: { code: 'ACCESS_CHANGED' } });
    expect(served.batches.map((batch) => batch.entities?.length)).toEqual([MAX_READ_REFS, MAX_READ_REFS, MAX_READ_REFS, MAX_READ_REFS]);
    expect(nothingKept(state)).toEqual([0, 0]);
  });

  it('shows the failure with Try again on the page, and nothing of what was read', async () => {
    const served = restoring(2, () => 'other');
    const state = createClientState();
    renderApp(`/explore/${INVESTIGATION_A}`, served.client, state);
    expect(await screen.findByRole('button', { name: TRY_AGAIN })).toBeTruthy();
    expect(screen.queryByText('read under', { exact: false })).toBeNull();
    expect(nothingKept(state)).toEqual([0, 0]);
  });
});
