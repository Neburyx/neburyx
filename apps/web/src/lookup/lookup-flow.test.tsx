import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ADDRESS, COMPANY, REGISTRY } from './lookup-fixtures.js';
import { deferred, fail, ok, renderDialog, server } from './lookup-test-rig.js';

const dialog = () => screen.getByRole('dialog', { name: 'Look this up outside?' });
const sendButton = (host: string) => screen.getByRole('button', { name: `Send to ${host}` });
const several = [REGISTRY, ADDRESS, COMPANY];

describe('the approvals of the flow', () => {
  it('shows only the newest choice when the choice changes while an earlier denial is still pending, and never has two approvals open', async () => {
    const slow = deferred<undefined>();
    const { calls, most, open } = renderDialog(several, { deny: async (_token, count) => (count === 1 ? (await slow.promise, { ok: true as const, value: { denied: true as const } }) : { ok: true as const, value: { denied: true as const } }) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    const user = userEvent.setup();
    await user.click(within(dialog()).getByRole('radio', { name: /Synthetic address check/ }));
    await user.click(within(dialog()).getByRole('radio', { name: /Synthetic company data/ }));
    await act(async () => slow.resolve(undefined));
    await waitFor(() => expect(sendButton('co.example.test').hasAttribute('disabled')).toBe(false));
    expect(calls.filter((call) => call.startsWith('prepare:'))).toEqual(['prepare:registry', 'prepare:company']);
    expect(most()).toBe(1);
    expect([...open]).toHaveLength(1);
    expect((within(dialog()).getByRole('radio', { name: /Synthetic company data/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('does not prepare again while an approval could not be declined, says so, and retries the denial on Try again', async () => {
    const { calls, open } = renderDialog(several, { deny: async (_token, count) => (count === 1 ? fail(server('INTERNAL_ERROR', 'down')) : ok({ denied: true as const })) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(within(dialog()).getByRole('radio', { name: /Synthetic address check/ }));
    await waitFor(() => expect(within(dialog()).getByRole('alert').textContent).toContain('Could not prepare this lookup'));
    expect(calls.filter((call) => call.startsWith('prepare:'))).toEqual(['prepare:registry']);
    expect(open.size).toBe(1);
    await userEvent.setup().click(within(dialog()).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sendButton('address.example.test').hasAttribute('disabled')).toBe(false));
    expect(calls.filter((call) => call.startsWith('deny:'))).toEqual(['deny:token-1', 'deny:token-1']);
    expect([...open]).toEqual(['token-2']);
  });

  it('keeps the approval after a refusal that came before it was used, and Close declines it', async () => {
    const { calls, open, finished } = renderDialog([REGISTRY], { send: () => fail(server('CONFLICT', 'changed', { reason: 'lookup-changed' })) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(sendButton('lookup.example.test'));
    await waitFor(() => expect(dialog().textContent).toContain('What would be sent has changed'));
    expect(open.size).toBe(0);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(finished).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(calls).toContain('deny:token-1'));
  });

  it('declines an approval left open by a refusal when Prepare again is chosen, before it prepares', async () => {
    const { calls } = renderDialog([REGISTRY], { send: () => fail(server('CONFLICT', 'changed', { reason: 'lookup-changed' })) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    const user = userEvent.setup();
    await user.click(sendButton('lookup.example.test'));
    await waitFor(() => expect(dialog().textContent).toContain('What would be sent has changed'));
    await user.click(within(dialog()).getByRole('button', { name: 'Prepare again' }));
    await waitFor(() => expect(calls.filter((call) => call.startsWith('prepare:'))).toHaveLength(2));
    expect(calls.indexOf('deny:token-1')).toBeLessThan(calls.lastIndexOf('prepare:registry'));
  });
});
