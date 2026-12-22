import { act, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { openEntity } from '../investigations/open-flow.js';
import { knowing, nodeOf } from '../investigations/test-data.js';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { createClientState } from '../state/client-state.js';
import { me, renderApp, source } from '../test-utils.js';

const PLAIN = { ...nodeOf('source-a', 'kind-a', 'A-1'), display: { title: 'Ada Example', type: 'kind-a' } };
const MASKED = { ...PLAIN, display: { title: 'A•• E••••••', type: 'kind-a' } };

async function workspace(masked: 'read' | 'fails') {
  const { client } = knowing([], {
    getMe: async () => ({ ok: true, value: me({ capabilities: ['explore'] }) }),
    getSources: async () => ({ ok: true, value: { items: [source('source-a')], nextCursor: null } }),
    lookupEntity: async () => ({ ok: true, value: PLAIN }),
    readRefs: async () => (masked === 'read' ? { ok: true, value: { nodes: [MASKED], edges: [], missing: { entities: [], edges: [] } } } : { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }),
  });
  const state = createClientState();
  await openEntity(client, state, { sourceId: 'source-a', entity: PLAIN.ref }, { principalId: 'principal-1', mask: false, viewOnly: true });
  renderApp('/explore', client, state);
  expect(await screen.findByRole('heading', { level: 1, name: 'Ada Example' })).toBeDefined();
  act(() => maskSwitchOf(state, client).turn(true));
  return { state };
}

describe('turning masking on in an unsaved workspace', () => {
  it('shows the title the entity has when it is read masked, and no longer the plain one', async () => {
    await workspace('read');
    expect(await screen.findByRole('heading', { level: 1, name: 'A•• E••••••' })).toBeDefined();
    expect(document.body.textContent).not.toContain('Ada Example');
  });

  it('keeps the plain title off a read that fails, and offers to read again', async () => {
    await workspace('fails');
    expect(await screen.findByRole('group', { name: 'Masking change failed' })).toBeDefined();
    expect(document.body.textContent).not.toContain('Ada Example');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });
});

describe('an entity with no display title', () => {
  it('is named by its kind in the header, never by its reference', async () => {
    const blank = { ...nodeOf('source-a', 'kind-a', 'k1:opaque-reference'), display: { title: '', type: 'kind-a' } };
    const { client } = knowing([], { getMe: async () => ({ ok: true, value: me({ capabilities: ['explore'] }) }), getSources: async () => ({ ok: true, value: { items: [source('source-a')], nextCursor: null } }), lookupEntity: async () => ({ ok: true, value: blank }) });
    const state = createClientState();
    await openEntity(client, state, { sourceId: 'source-a', entity: blank.ref }, { principalId: 'principal-1', mask: false, viewOnly: true });
    renderApp('/explore', client, state);
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading.textContent).not.toContain('opaque-reference');
    expect(heading.textContent).not.toBe('');
  });
});
