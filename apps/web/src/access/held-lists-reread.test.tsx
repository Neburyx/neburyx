import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { agentCheckedListResponseSchema, savedCheckedListResponseSchema } from '@neburyx/contracts';
import { RUN_ID, settle } from '../agent-run/agent-test-kit.js';
import { createCheckedList } from '../agent-run/checked-list-view.js';
import { SavedListPanel } from '../agent-run/saved-list-view.js';
import type { ApiClient } from '../api/client.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { createStore } from '../state/store.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

afterEach(cleanup);

const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const PLAN_VERSION = 'look-for-me:3c9e1f0a1b2c3d4e5f607182';

/** A list whose one check is named, so that two readings can be told apart. */
const listNamed = (label: string) =>
  agentCheckedListResponseSchema.parse({
    runId: RUN_ID,
    runState: 'finished',
    planVersion: PLAN_VERSION,
    counts: { completed: 1 },
    items: [{ checkId: 'run-patterns:0', version: { plan: PLAN_VERSION, patternList: 'list.1' }, label, state: 'completed', figures: [] }],
  });

/** A list route that answers each call when the test lets it, under the tags the server holds then. */
function listRoute() {
  let tags = TAGS;
  let label = 'Pattern read first';
  let waiting: Promise<void> | undefined;
  let calls = 0;
  return {
    calls: () => calls,
    serve: async <T extends object>(answer: (label: string) => T) => {
      calls += 1;
      const served = under(answer(label), tags);
      await waiting;
      return { ok: true as const, value: served };
    },
    next(name: string, held = tags): void {
      label = name;
      tags = held;
    },
    hold(): () => Promise<void> {
      let release = (): void => undefined;
      waiting = new Promise((resolve) => (release = resolve));
      return async () => {
        await act(async () => {
          release();
          await settle();
        });
      };
    },
  };
}

type Route = ReturnType<typeof listRoute>;

const investigationShown = (): ClientState => {
  const state = createClientState();
  state.show({ id: INVESTIGATION, sourceId: 'a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' }, sourceState: 'available' }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
  return state;
};

const VIEWS = {
  'the checked list of a run': (route: Route, state: ClientState) => {
    const client = {
      getAgentRunCheckedList: () => route.serve(listNamed),
      saveCheckedList: () => Promise.reject(new Error('no save is pressed')),
      getSavedCheckedList: () => Promise.reject(new Error('no saved list is read')),
    } as Pick<ApiClient, 'getAgentRunCheckedList' | 'saveCheckedList' | 'getSavedCheckedList'>;
    const { body: Body } = createCheckedList(client);
    return (
      <ClientStateProvider state={state}>
        <Body investigationId={INVESTIGATION} runId={RUN_ID} mask={false} />
      </ClientStateProvider>
    );
  },
  'the saved list of an investigation': (route: Route, state: ClientState) => {
    const client = {
      getSavedCheckedList: () => route.serve((label) => savedCheckedListResponseSchema.parse({ savedAt: '2026-12-03T22:14:00.000Z', saverName: 'Saver One', runShortId: RUN_ID.slice(0, 8), list: listNamed(label) })),
    } as Pick<ApiClient, 'getSavedCheckedList'>;
    return (
      <ClientStateProvider state={state}>
        <SavedListPanel binding={{ view: createStore(true), client, now: () => new Date('2026-12-04T09:00:00.000Z') }} />
      </ClientStateProvider>
    );
  },
};

async function shownList(view: keyof typeof VIEWS, restricted: boolean) {
  const state = investigationShown();
  const record = heldRecord(state, { restricted });
  const route = listRoute();
  await act(async () => void render(record.within(VIEWS[view](route, state))));
  await screen.findByText('Pattern read first');
  return { record, route };
}

const drawn = (name: string) => screen.queryByText(name);

describe.each(Object.keys(VIEWS) as (keyof typeof VIEWS)[])('%s on the page', (view) => {
  it('is read from the server again before it is drawn again, for a person a type is hidden from', async () => {
    const h = await shownList(view, true);
    h.record.fail();
    await h.record.readAgain();
    expect(drawn('Pattern read first')).toBeNull();
    h.route.next('Pattern read now');
    const release = h.route.hold();
    h.record.restore();
    await h.record.readAgain();
    expect(h.route.calls()).toBe(2);
    expect(drawn('Pattern read first')).toBeNull();
    await release();
    expect(await screen.findByText('Pattern read now')).toBeTruthy();
    expect(drawn('Pattern read first')).toBeNull();
  });

  it.each([
    ['another allowance', OTHER_ALLOWANCE],
    ['another identity', OTHER_IDENTITY],
  ])('is read again after %s, and the earlier list is not drawn meanwhile', async (_name, tags) => {
    const h = await shownList(view, false);
    h.route.next('Pattern read now', tags);
    const release = h.route.hold();
    await h.record.change(tags);
    expect(h.route.calls()).toBe(2);
    expect(drawn('Pattern read first')).toBeNull();
    await release();
    expect(await screen.findByText('Pattern read now')).toBeTruthy();
    expect(h.route.calls()).toBe(2);
  });
});
