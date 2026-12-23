import type { MeResponse } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { ShellData } from '../shell/shell-data.js';
import { createStore } from '../state/store.js';
import { lookupAccessOf } from './lookup-access.js';

const person = (capabilities: MeResponse['capabilities']) => ({ phase: 'ready', data: { capabilities } }) as unknown as ShellData['me'];

describe('whether a person may look something up', () => {
  it('is yes until their record says they may not export, keeps the last answer while it cannot be read, and reads it again when asked', () => {
    const reloadMe = vi.fn<() => void>();
    const shell = createStore({ me: { phase: 'loading' }, reloadMe } as unknown as ShellData);
    const access = lookupAccessOf(shell);
    const told = vi.fn<() => void>();
    access.allowed.subscribe(told);
    expect(access.allowed.getState()).toBe(true);
    const answer = (me: ShellData['me']): void => shell.setState({ ...shell.getState(), me });
    answer(person(['explore']));
    expect(access.allowed.getState()).toBe(false);
    answer({ phase: 'failed' } as unknown as ShellData['me']);
    expect(access.allowed.getState()).toBe(false);
    answer(person(['explore', 'save', 'export']));
    expect(access.allowed.getState()).toBe(true);
    expect(told).toHaveBeenCalledTimes(2);
    access.reread();
    expect(reloadMe).toHaveBeenCalledTimes(1);
  });
});
