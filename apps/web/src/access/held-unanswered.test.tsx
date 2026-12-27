import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { createStore, readable } from '../state/store.js';
import type { ShellData } from '../shell/shell-data.js';
import { bindHeldAccess, heldAccessOf, useListedRows } from './held-access.js';
import { ACCESS, TAGS, under } from './held-kit.js';

/** A record that is bound and has not answered yet. */
function unanswered() {
  const state = createClientState();
  const shell = createStore<ShellData>({ me: { status: 'loading' }, reloadMe: () => undefined } as unknown as ShellData);
  bindHeldAccess(state, readable(shell));
  return state;
}

describe('before the person’s record has first answered', () => {
  it('nothing that names an access is current, and nothing that names none is judged', () => {
    const access = heldAccessOf(unanswered());
    expect(access.standing({ sourceId: 'a', under: TAGS })).toBe('unchecked');
    expect(access.standing({ sourceId: 'a', under: undefined })).toBe('current');
    expect(access.accessOf('a')).not.toBe(ACCESS);
  });

  it('a listed row that names an access is not drawn, and one that names none is', () => {
    const state = unanswered();
    const wrapper = ({ children }: { readonly children: ReactNode }) => <ClientStateProvider state={state}>{children}</ClientStateProvider>;
    const { result } = renderHook(() => useListedRows(), { wrapper });
    expect(result.current.mayDraw(under({ sourceId: 'a' }, TAGS), true)).toBe(false);
    expect(result.current.mayDraw({ sourceId: 'a' }, true)).toBe(true);
  });
});
