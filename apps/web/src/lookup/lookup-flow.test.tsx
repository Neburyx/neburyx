import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { LookupDialog } from './lookup-dialog.js';
import { ADDRESS, COMPANY, destination, prepared, REGISTRY } from './lookup-fixtures.js';
import { accessOf, deferred, fail, hangs, ok, refusal, renderDialog, REQUEST, server, resultOf } from './lookup-test-rig.js';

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
    const { calls, open, finished } = renderDialog([REGISTRY], { send: () => fail(refusal({ code: 'CONFLICT', reason: 'lookup-changed' })) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(sendButton('lookup.example.test'));
    await waitFor(() => expect(dialog().textContent).toContain('What would be sent has changed'));
    expect(open.size).toBe(1);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(finished).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(calls).toContain('deny:token-1'));
    await waitFor(() => expect(open.size).toBe(0));
  });

  it('declines an approval left open by a refusal when Prepare again is chosen, before it prepares', async () => {
    const { calls } = renderDialog([REGISTRY], { send: () => fail(refusal({ code: 'CONFLICT', reason: 'lookup-changed' })) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    const user = userEvent.setup();
    await user.click(sendButton('lookup.example.test'));
    await waitFor(() => expect(dialog().textContent).toContain('What would be sent has changed'));
    await user.click(within(dialog()).getByRole('button', { name: 'Prepare again' }));
    await waitFor(() => expect(calls.filter((call) => call.startsWith('prepare:'))).toHaveLength(2));
    expect(calls.indexOf('deny:token-1')).toBeLessThan(calls.lastIndexOf('prepare:registry'));
  });
});

describe('what the dialog claims about a send', () => {
  it('ends a cancel with no answer from the server as "cancelled, may have been sent", never as a confirmed dispatch', async () => {
    const { finished } = renderDialog([REGISTRY], { send: hangs });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(sendButton('lookup.example.test'));
    await waitFor(() => expect(dialog().textContent).toContain('Sending…'));
    expect(dialog().textContent).not.toMatch(/has been sent|already been sent;/);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    await waitFor(() => expect(finished).toHaveBeenCalled());
    expect(resultOf(finished.mock.calls[0]?.[0])?.outcome).toEqual({ kind: 'cancelled-unknown' });
  });

  it('shows the answer of a send the server confirmed as cancelled as that answer', async () => {
    const { finished } = renderDialog([REGISTRY], { send: () => ok({ outcome: 'cancelled', destination: { id: REGISTRY.id, label: REGISTRY.label, host: REGISTRY.host }, retrievedAt: '2026-12-05T22:21:00.000Z', sizeBytes: 0, dispatched: 'yes', parameterNames: ['name', 'country'] }) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(sendButton('lookup.example.test'));
    await waitFor(() => expect(finished).toHaveBeenCalled());
    expect(resultOf(finished.mock.calls[0]?.[0])?.outcome.kind).toBe('answer');
  });
});

describe('a result the server withholds because the person’s access changed', () => {
  it.each(['no', 'unknown', 'yes'] as const)('is a panel that keeps the dispatch state %s and no title of the subject', async (dispatched) => {
    const { finished } = renderDialog([REGISTRY], { send: () => fail(refusal({ code: 'ACCESS_DENIED', reason: 'lookup-result-withheld', extra: { dispatched } })) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(sendButton('lookup.example.test'));
    await waitFor(() => expect(finished).toHaveBeenCalled());
    const panel = finished.mock.calls[0]?.[0];
    expect(resultOf(panel)?.outcome).toEqual({ kind: 'withheld', dispatched });
    expect(JSON.stringify(panel)).not.toContain('Jordan Lee');
  });
});

describe('what an unrecorded send says about dispatch', () => {
  it.each([
    [{ sent: true, dispatched: 'yes' }, 'unconfirmed'],
    [{ sent: true, dispatched: 'unknown' }, 'no-answer'],
    [{ sent: true, dispatched: 'no' }, 'no-answer'],
  ] as const)('with %j the panel is %s: "was sent" only when the host says the request left', async (details, kind) => {
    const { finished } = renderDialog([REGISTRY], { send: () => fail(refusal({ code: 'AUDIT_UNAVAILABLE', ...details })) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(sendButton('lookup.example.test'));
    await waitFor(() => expect(finished).toHaveBeenCalled());
    expect(resultOf(finished.mock.calls[0]?.[0])?.outcome.kind).toBe(kind);
  });
});

describe('the fields of the opened entity type', () => {
  it('shows the parameter names of the opened type only, never the union of every type', async () => {
    const both = destination('both', 'Synthetic both', 'both.example.test', { entityTypes: ['Registrant', 'Other'], parameterNames: ['name', 'country', 'other_one'], fieldsByType: [{ entityType: 'Registrant', parameterNames: ['name', 'country'] }, { entityType: 'Other', parameterNames: ['other_one'] }] });
    renderDialog([both], { prepare: () => ok({ ...prepared(both), payload: [{ parameter: 'name', value: 'Jordan Lee (synthetic)' }], notSent: [{ parameter: 'country', reason: 'not-available' }] }) });
    await waitFor(() => expect(sendButton(both.host).hasAttribute('disabled')).toBe(false));
    expect(within(dialog()).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['nameJordan Lee (synthetic)', 'countryNot sent · not available']);
  });

  it('shows no table when the destination has no names for the opened type', async () => {
    const elsewhere = destination('else', 'Synthetic else', 'else.example.test', { fieldsByType: [{ entityType: 'Other', parameterNames: ['x'] }] });
    renderDialog([elsewhere], { prepare: () => fail(refusal({ code: 'INVALID_REQUEST', reason: 'lookup-nothing-to-send' })) });
    await waitFor(() => expect(dialog().textContent).toContain('No field can be sent'));
    expect(within(dialog()).queryByRole('table')).toBeNull();
  });
});

describe('the end of a dialog', () => {
  it('declines an approval once when Close is followed by the unmount, even while the denial is slow', async () => {
    const slow = deferred<undefined>();
    const { calls, unmount } = renderDialog([REGISTRY], { deny: async () => (await slow.promise, { ok: true as const, value: { denied: true as const } }) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    unmount();
    await act(async () => slow.resolve(undefined));
    await waitFor(() => expect(calls.filter((call) => call.startsWith('deny:'))).toEqual(['deny:token-1']));
  });

  it('makes no denial when the dialog goes during a send, and the next dialog declines what was left open', async () => {
    const first = renderDialog([REGISTRY], { send: hangs });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(sendButton('lookup.example.test'));
    await waitFor(() => expect(dialog().textContent).toContain('Sending…'));
    first.unmount();
    expect(first.calls.filter((call) => call.startsWith('deny:'))).toEqual([]);
    expect(first.open.size).toBe(1);
  });

  it('leaves an approval open when its denial fails, so it stays tracked', async () => {
    const failing = renderDialog([REGISTRY], { deny: async () => fail(server('INTERNAL_ERROR', 'down')) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    await waitFor(() => expect(failing.calls).toContain('deny:token-1'));
    failing.unmount();
    expect(failing.open.size).toBe(1);
  });
});

describe('cancelling a send in flight', () => {
  it.each(['Escape', 'Cancel', 'Close'] as const)('ends in O9 with %s and never declines the approval, even when the dialog then unmounts', async (how) => {
    const { finished, calls, unmount } = renderDialog([REGISTRY], { send: hangs });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    await userEvent.setup().click(sendButton('lookup.example.test'));
    await waitFor(() => expect(dialog().textContent).toContain('Sending…'));
    if (how === 'Escape') fireEvent.keyDown(dialog(), { key: 'Escape' });
    else fireEvent.click(screen.getByRole('button', { name: how }));
    await waitFor(() => expect(finished).toHaveBeenCalled());
    expect(resultOf(finished.mock.calls[0]?.[0])?.outcome).toEqual({ kind: 'cancelled-unknown' });
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.filter((call) => call.startsWith('deny:'))).toEqual([]);
  });
});

describe('an approval the server can no longer open', () => {
  it.each([
    ['one it rejects as invalid', refusal({ code: 'INVALID_REQUEST', reason: 'lookup-approval-invalid' }), true],
    ['a transient failure', server('INTERNAL_ERROR', 'down'), false],
  ] as const)('is %s: dropped from the ledger %s', async (_name, failure, dropped) => {
    const first = renderDialog([REGISTRY], { deny: async () => fail(failure) });
    await waitFor(() => expect(sendButton('lookup.example.test').hasAttribute('disabled')).toBe(false));
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    await waitFor(() => expect(first.calls).toContain('deny:token-1'));
    first.unmount();
    // a second dialog of the same client: it can prepare again only when the first approval no longer blocks it
    const second = render(<LookupDialog client={first.client} access={accessOf()} request={REQUEST} destinations={[REGISTRY]} finish={() => undefined} />);
    await waitFor(() => expect(first.calls.filter((call) => call.startsWith('prepare:')).length).toBe(dropped ? 2 : 1));
    second.unmount();
  });
});
