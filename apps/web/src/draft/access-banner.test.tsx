import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BannerProvider } from '../banner/banner-context.js';
import { createBuiltInBannerController } from '../banner/built-in-causes.js';
import { StatusBanner } from '../banner/status-banner.js';
import type { ApiClient } from '../api/client.js';
import { ReadOnlyBannerSync } from '../lifecycle/read-only-banner.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { key, result } from '../state/test-data.js';
import { AccessChangedBanner } from './access-banner.js';
import { accessNoticesOf } from './access-notice.js';
import { MappingChangeBanner } from './mapping-banner.js';
import { mappingNoticesOf } from './mapping-notice.js';

afterEach(cleanup);

const ID = '0192f000-0000-7000-8000-0000000000a1';
const HEADLINE = 'Your access changed since this view was saved.';

function started(record: { readonly status?: 'open' | 'closed'; readonly viewOnly?: boolean; readonly sourceState?: 'available' | 'removed' } = {}, before: (state: ClientState) => void = () => undefined) {
  const state: ClientState = createClientState();
  state.bindSource('demo');
  const read = result('demo', ['A']);
  state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' }, sourceState: 'available', ...record }, resultKeys: [key('demo')], nodeRefs: read.nodes.map((node) => node.ref), edgeRefs: [] }, [{ key: key('demo'), result: read }]);
  accessNoticesOf(state).set(ID);
  before(state);
  render(
    <ClientStateProvider state={state}>
      <BannerProvider controller={createBuiltInBannerController()}>
        <StatusBanner />
        <ReadOnlyBannerSync client={{} as ApiClient} />
        <AccessChangedBanner />
        <MappingChangeBanner />
      </BannerProvider>
    </ClientStateProvider>,
  );
  return state;
}

const shown = () => screen.queryByRole('region', { name: 'Request status' });

describe('the access-changed banner', () => {
  it('says that the access changed, names nothing and stays, in amber and without taking the focus', () => {
    started();
    expect(shown()?.textContent).toBe(`Access changed${HEADLINE}It is shown as you may see it now.`);
    expect(shown()?.className).toContain('status-banner--caution');
    expect(shown()?.className).toContain('status-banner--state');
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('is not drawn for another investigation than the one whose read said so, or once a read says nothing', () => {
    const state = started({}, (held) => accessNoticesOf(held).set('0192f000-0000-7000-8000-0000000000a2'));
    expect(shown()).toBeNull();
    act(() => accessNoticesOf(state).set(ID));
    expect(shown()?.textContent).toContain(HEADLINE);
    act(() => accessNoticesOf(state).set(undefined));
    expect(shown()).toBeNull();
  });

  it('is said before a mapping change, whose banner follows once it is dismissed', () => {
    started({}, (state) => mappingNoticesOf(state).set({ investigationId: ID, droppedFilters: [], hasUnmapped: false, canChange: true }));
    expect(shown()?.textContent).toContain(HEADLINE);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(shown()?.textContent).toContain('The mapping changed since this view was saved.');
  });

  it('is said to a person who can only view', () => {
    started({ viewOnly: true });
    expect(shown()?.textContent).toContain(HEADLINE);
  });

  it.each([
    ['is closed', { status: 'closed' }],
    ['lost its source', { sourceState: 'removed' }],
  ] as const)('gives way where the investigation %s, whose own banner is shown', (_name, record) => {
    started(record);
    expect(shown()).not.toBeNull();
    expect(shown()?.textContent).not.toContain(HEADLINE);
  });
});
