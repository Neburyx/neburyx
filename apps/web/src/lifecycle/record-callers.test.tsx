import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DeleteInvestigationResponse, Investigation } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { createBannerController } from '../banner/banner-controller.js';
import { fakeClient } from '../api/fake-client.js';
import { ID, flush, failure, investigationOf, renderLifecycle, shownState } from './harness.js';
import { begin, observe, refreshRecord } from './refresh-record.js';
import { changeStatus } from './status-flow.js';

const read = (investigation: Investigation) => ({ ok: true as const, value: { investigation } as never });

/** Reads that answer when the test says. */
function heldReads() {
  const waiting: ((investigation: Investigation) => void)[] = [];
  const getInvestigation = vi.fn(() => new Promise<never>((resolve) => void waiting.push((investigation) => resolve(read(investigation) as never))));
  return { getInvestigation, answer: (at: number, investigation: Investigation): void => void act(() => waiting[at]?.(investigation)) };
}

describe('the callers of the record read again, when a newer read overtakes an older one', () => {
  it('leaves the banner as the newer Reload left it, and shows no network failure for the older one', async () => {
    const { getInvestigation, answer } = heldReads();
    const state = shownState('closed', 4);
    renderLifecycle(state, { getInvestigation, changeInvestigationStatus: async () => ({ ok: false, failure: failure('CONFLICT', 'This item was changed elsewhere. Reload to continue.') }) });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Reopen' }));
    await flush();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(getInvestigation).toHaveBeenCalledTimes(2);
    answer(1, investigationOf('open', 9, 'Newer'));
    await flush();
    expect(screen.queryByText('This item was changed elsewhere. Reload to continue.')).toBeNull();
    answer(0, investigationOf('open', 9, 'Newer'));
    await flush();
    expect(screen.queryByText('The request could not be sent. Try again.')).toBeNull();
    expect(state.investigation.getState().record).toMatchObject({ title: 'Newer', version: 9, status: 'open' });
  });

  it('dismisses the banner when a Reload is overtaken by a request that put a fresher record on screen', async () => {
    const { getInvestigation, answer } = heldReads();
    const state = shownState('closed', 4);
    renderLifecycle(state, { getInvestigation, changeInvestigationStatus: async () => ({ ok: false, failure: failure('CONFLICT', 'This item was changed elsewhere. Reload to continue.') }) });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Reopen' }));
    await flush();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    act(() => void observe(state, begin(state), ID, { title: 'Newer', version: 9, status: 'open', sourceState: 'available' }));
    answer(0, investigationOf('open', 9, 'Newer'));
    await flush();
    expect(screen.queryByText('This item was changed elsewhere. Reload to continue.')).toBeNull();
  });

  it('leaves the delete dialog as the newer Reload left it', async () => {
    const { getInvestigation, answer } = heldReads();
    const deleteInvestigation = vi.fn(async (): Promise<ApiResult<DeleteInvestigationResponse>> => ({ ok: false, failure: failure('CONFLICT', 'This item was changed elsewhere. Reload to continue.') }));
    renderLifecycle(shownState('open', 3), { getInvestigation, deleteInvestigation });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Investigation menu' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const dialog = (): HTMLElement => screen.getByRole('dialog', { name: 'Delete this investigation?' });
    await user.click(within(dialog()).getByRole('button', { name: 'Delete investigation' }));
    await flush();
    await user.click(within(dialog()).getByRole('button', { name: 'Reload' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Reload' }));
    expect(getInvestigation).toHaveBeenCalledTimes(2);
    answer(1, investigationOf('open', 5, 'Newer'));
    await flush();
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    answer(0, investigationOf('open', 5, 'Newer'));
    await flush();
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });

  it('does not let the reply of a status change that was sent earlier roll back a fresher read', async () => {
    const state = shownState('open', 3);
    let reply: ((answer: ApiResult<{ investigation: Investigation & { closedAt: string | null; archivedAt: string | null } }>) => void) | undefined;
    const client = fakeClient({
      changeInvestigationStatus: () => new Promise((resolve) => void (reply = resolve as never)),
      getInvestigation: async () => read({ ...investigationOf('open', 5, 'Fresher') }) as never,
    });
    const changing = changeStatus({ client, state, banner: createBannerController() }, 'archived');
    await flush();
    await refreshRecord(client, state, ID);
    expect(state.investigation.getState().record).toMatchObject({ title: 'Fresher', version: 5, status: 'open' });
    reply?.({ ok: true, value: { investigation: { ...investigationOf('archived', 4), closedAt: null, archivedAt: '2026-12-02T10:00:00.000Z' } } });
    await changing;
    expect(state.investigation.getState().record).toMatchObject({ title: 'Fresher', version: 5, status: 'open', readOnly: false });
  });
});
