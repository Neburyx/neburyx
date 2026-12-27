import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LookupPrepareResponse, LookupSendResponse } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { ADDRESS, COMPANY, destination, found, prepared, REGISTRY } from './lookup-fixtures.js';
import type { PanelState } from './lookup-flow.js';
import { LookupDialog } from './lookup-dialog.js';
import { accessOf, backend, type Behaviour, deferred, fail, hangs, ok, refusal, renderDialog, REQUEST, server, resultOf } from './lookup-test-rig.js';

const dialog = () => screen.getByRole('dialog', { name: 'Look this up outside?' });
const ready = async () => waitFor(() => expect(screen.getByRole('button', { name: 'Send to lookup.example.test' }).hasAttribute('disabled')).toBe(false));
const buttons = () => within(dialog()).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);

afterEach(() => vi.useRealTimers());

describe('the dialog with one destination', () => {
  it('shows the subject, the destination as set by the operator, exactly what will be sent, the three notes, Cancel and Send to the host, and has sent nothing', async () => {
    const { calls } = renderDialog([REGISTRY]);
    await ready();
    const text = dialog().textContent ?? '';
    expect(text).toContain('Jordan Lee (synthetic) · Registrant. Check what leaves before you confirm. Nothing is sent until you do.');
    expect(text).toContain('Synthetic registry lookup');
    expect(text).toContain('lookup.example.test');
    expect(text).toContain('Set by your operator');
    expect(text).toContain('Exactly what will be sent');
    const rows = within(dialog()).getAllByRole('row').slice(1).map((row) => row.textContent);
    expect(rows).toEqual(['nameJordan Lee (synthetic)', 'countryUS']);
    expect(text).toContain('Only the fields listed above go, to this destination. Nothing else from the investigation is sent.');
    expect(text).toContain('The audit log records who, when, the destination, the field names and the size of the result. It does not record the values.');
    expect(text).toContain('What comes back is outside material. It is shown apart from the evidence and is never added to the graph.');
    expect(buttons()).toEqual(['Close', 'Cancel', 'Send to lookup.example.test']);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(calls).toEqual(['prepare:registry']);
  });

  it('sends exactly once for two quick activations of Send, with the button disabled while it runs', async () => {
    const answer = deferred<never>();
    const { calls, finished } = renderDialog([REGISTRY], { send: () => answer.promise as never });
    await ready();
    const send = screen.getByRole('button', { name: 'Send to lookup.example.test' });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' }).hasAttribute('disabled')).toBe(true));
    expect(calls.filter((call) => call.startsWith('send:'))).toEqual(['send:token-1']);
    expect(finished).not.toHaveBeenCalled();
  });
});

describe('closing the dialog before Send', () => {
  const ways: ReadonlyArray<readonly [string, () => void]> = [
    ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
    ['Escape', () => fireEvent.keyDown(dialog(), { key: 'Escape' })],
    ['the ×', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
    ['a click outside', () => fireEvent.mouseDown(dialog().parentElement as HTMLElement)],
  ];

  it.each(ways)('with %s sends nothing and declines the approval the dialog holds, once', async (_name, close) => {
    const { calls, open, finished } = renderDialog([REGISTRY]);
    await ready();
    close();
    await waitFor(() => expect(finished).toHaveBeenCalledWith(undefined));
    expect(calls).toEqual(['prepare:registry', 'deny:token-1']);
    expect(open.size).toBe(0);
  });

  it('declines an approval that comes back after the dialog was closed', async () => {
    const late = deferred<ReturnType<typeof prepared>>();
    const { calls, open, finished } = renderDialog([REGISTRY], { prepare: async () => ({ ok: true, value: await late.promise }) });
    await waitFor(() => expect(calls).toContain('prepare:registry'));
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(finished).toHaveBeenCalledWith(undefined);
    await act(async () => late.resolve(prepared()));
    await waitFor(() => expect(calls).toContain('deny:token-approval-1'));
    expect(open.size).toBe(0);
  });
});

describe('closing the dialog at once', () => {
  it('asks for no approval at all when the dialog is closed before the preparation has gone out', async () => {
    const { calls, finished } = renderDialog([REGISTRY]);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(finished).toHaveBeenCalledWith(undefined);
    await act(async () => undefined);
    expect(calls).toEqual([]);
  });
});

describe('the chooser of several destinations', () => {
  const several = [REGISTRY, ADDRESS, COMPANY];

  it('has the label, a radio for each destination, the Internal network badge only where it is set, the note, and the first destination chosen', async () => {
    renderDialog(several);
    await ready();
    expect(within(dialog()).getByText('Destination · set by your operator')).toBeTruthy();
    const radios = within(dialog()).getAllByRole('radio');
    expect(radios.map((radio) => (radio as HTMLInputElement).checked)).toEqual([true, false, false]);
    expect(within(dialog()).getAllByText('Internal network')).toHaveLength(1);
    expect(within(radios[2]?.closest('label') as HTMLElement).getByText('Internal network')).toBeTruthy();
    expect(dialog().textContent).toContain('Up to 8 destinations. The fields below are the ones the chosen destination takes. Press Send only after you have checked them.');
    expect(within(dialog()).queryByText('Set by your operator')).toBeNull();
  });

  it('names the host of the chosen destination on the button, and choosing another declines the first approval before it prepares the second, so one is open at most', async () => {
    const { calls, most } = renderDialog(several);
    await ready();
    await userEvent.setup().click(within(dialog()).getByRole('radio', { name: /Synthetic address check/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send to address.example.test' }).hasAttribute('disabled')).toBe(false));
    expect(calls).toEqual(['prepare:registry', 'deny:token-1', 'prepare:second']);
    expect(most()).toBe(1);
  });

  it('moves the choice with the arrow keys, and declines before it prepares again each time', async () => {
    const { calls, most } = renderDialog(several);
    await ready();
    const user = userEvent.setup();
    within(dialog()).getAllByRole('radio')[0]?.focus();
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(calls).toContain('prepare:second'));
    expect(calls.slice(0, 3)).toEqual(['prepare:registry', 'deny:token-1', 'prepare:second']);
    expect(most()).toBe(1);
  });

  it('shows no chooser for one destination', async () => {
    renderDialog([destination('one', 'Only one', 'one.example.test')]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send to one.example.test' })).toBeTruthy());
    expect(screen.queryByRole('radio')).toBeNull();
  });
});

describe('keyboard and announcement', () => {
  it('names the dialog by its title and describes it by the subject and the destination', async () => {
    renderDialog([REGISTRY]);
    await ready();
    const description = dialog().getAttribute('aria-describedby')?.split(' ').map((id) => document.getElementById(id)?.textContent).join(' ') ?? '';
    expect(description).toContain('Jordan Lee (synthetic) · Registrant.');
    expect(description).toContain('Synthetic registry lookup');
  });

  it('takes the focus in, and keeps Tab inside: the chosen radio, Cancel, Send, then round to the radio', async () => {
    renderDialog([REGISTRY, ADDRESS]);
    await ready();
    const user = userEvent.setup();
    const radio = within(dialog()).getAllByRole('radio')[0];
    expect(document.activeElement).toBe(radio);
    await user.tab();
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await user.tab();
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Send to lookup.example.test' }));
    await user.tab();
    expect(document.activeElement).toBe(radio);
  });

  it('gives the focus back to the trigger when it closes', async () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    const { finished, unmount } = renderDialog([REGISTRY], {}, { request: { investigationId: 'inv-1', sourceId: 'a', ref: { entityType: 'Registrant', stableId: 'C-1' }, mask: false, subject: { title: 'Jordan Lee (synthetic)', kind: 'Registrant' }, returnTo: trigger } });
    await ready();
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(finished).toHaveBeenCalled();
    unmount();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    trigger.remove();
  });
});

describe('what the dialog shows when preparing', () => {
  it('shows the reading line, no values and a Send that does nothing until the payload has arrived', async () => {
    const wait = deferred<ReturnType<typeof prepared>>();
    const { calls } = renderDialog([REGISTRY], { prepare: async () => ({ ok: true, value: await wait.promise }) });
    expect(dialog().textContent).toContain('Jordan Lee (synthetic) · Registrant. Reading what can be sent…');
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send.hasAttribute('disabled')).toBe(true);
    fireEvent.click(send);
    expect(calls.filter((call) => call.startsWith('send:'))).toEqual([]);
    await act(async () => wait.resolve(prepared()));
    await ready();
  });

  it('says it could not prepare, in the generic words, with Cancel and Try again, which prepares again', async () => {
    const { calls } = renderDialog([REGISTRY], { prepare: (_d, count) => (count === 1 ? fail(server('INTERNAL_ERROR', 'Something went wrong.')) : ok(prepared())) });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not prepare this lookup'));
    expect(screen.getByRole('alert').textContent).toContain('Nothing was sent. Try again in a moment. If it keeps failing, ask an administrator.');
    expect(buttons()).toEqual(['Close', 'Cancel', 'Try again']);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    await ready();
    expect(calls.filter((call) => call.startsWith('prepare')).length).toBe(2);
  });

  it.each([
    ['a closed investigation', refusal({ code: 'CONFLICT', reason: 'investigation-read-only', extra: { status: 'closed' } })],
    ['an archived investigation', refusal({ code: 'CONFLICT', reason: 'investigation-read-only', extra: { status: 'archived' } })],
    ['a source that was re-pointed', refusal({ code: 'CONFLICT', reason: 'source-changed', extra: { sourceState: 'repointed' } })],
    ['a source that is no longer configured', refusal({ code: 'CONFLICT', reason: 'source-changed', extra: { sourceState: 'removed' } })],
    ['a source that cannot be reached', refusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' })],
    ['an entity this destination does not take', refusal({ code: 'INVALID_REQUEST', reason: 'lookup-entity-not-taken' })],
    ['an approval that is not valid', refusal({ code: 'INVALID_REQUEST', reason: 'lookup-approval-invalid' })],
  ])('says the server\'s sentence for %s, with nothing sent', async (_name, failure) => {
    const sentence = (failure as { message: string }).message;
    const { calls } = renderDialog([REGISTRY], { prepare: () => fail(failure) });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(sentence));
    expect(calls).toEqual(['prepare:registry']);
  });

  it.each([
    ['an unknown fault', server('INTERNAL_ERROR', 'a stack trace')],
    ['a destination that does not exist', server('NOT_FOUND', 'no such destination')],
  ])('says the generic words, not the server\'s, for %s', async (_name, failure) => {
    renderDialog([REGISTRY], { prepare: () => fail(failure) });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not prepare this lookup'));
    expect(screen.getByRole('alert').textContent).not.toContain((failure as { message: string }).message);
  });

  it('says a lookup is already running when it is the preparation that was refused, with Close only', async () => {
    renderDialog([REGISTRY], { prepare: () => fail(refusal({ code: 'CONFLICT', reason: 'lookup-running' })) });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('A lookup is already running'));
    expect(buttons()).toEqual(['Close', 'Close']);
  });

  it('says no field can be sent, with every field as not sent and Send disabled', async () => {
    renderDialog([REGISTRY], { prepare: () => fail(refusal({ code: 'INVALID_REQUEST', reason: 'lookup-nothing-to-send' })) });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('No field can be sent'));
    expect(screen.getByRole('alert').textContent).toContain('None of the fields this destination takes is available for this entity, so there is nothing to look up.');
    expect(within(dialog()).getAllByText('Not sent · not available')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Send to lookup.example.test' }).hasAttribute('disabled')).toBe(true);
  });

  it('shows a field that is not sent as one identical line that never says why, and keeps Send for the rest', async () => {
    renderDialog([REGISTRY], { prepare: () => ok({ ...prepared(), payload: [{ parameter: 'name', value: 'Jordan Lee (synthetic)' }], notSent: [{ parameter: 'country', reason: 'not-available' }] }) });
    await ready();
    expect(within(dialog()).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['nameJordan Lee (synthetic)', 'countryNot sent · not available']);
    expect(dialog().textContent).toContain('Some fields are not sent because they are not available. Nothing is added in their place.');
  });
});

describe('what the dialog says when Send is refused', () => {
  const sendRefused = (failure: ReturnType<typeof refusal>) => async () => {
    const made = renderDialog([REGISTRY], { send: () => fail(failure) });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Send to lookup.example.test' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    return made;
  };

  it('says the approval expired, with the minutes the answer names, and offers Close and Prepare again', async () => {
    await sendRefused(refusal({ code: 'CONFLICT', reason: 'lookup-approval-expired', extra: { approvalMinutes: 20 } }))();
    expect(screen.getByRole('alert').textContent).toContain('This approval has expired');
    expect(screen.getByRole('alert').textContent).toContain('An approval lasts 20 minutes. Nothing was sent. Prepare the lookup again to see what would be sent now.');
    expect(buttons()).toEqual(['Close', 'Close', 'Prepare again']);
  });

  it('says it was used, and that what would be sent changed, without saying what changed', async () => {
    await sendRefused(refusal({ code: 'CONFLICT', reason: 'lookup-approval-used' }))();
    expect(screen.getByRole('alert').textContent).toContain('This approval can no longer be used');
    expect(screen.getByRole('alert').textContent).toContain('A new lookup needs a new approval. Prepare it again to see what would be sent now.');
  });

  it('says what would be sent has changed with the one sentence, and Prepare again prepares and shows the new payload', async () => {
    const { calls } = await sendRefused(refusal({ code: 'CONFLICT', reason: 'lookup-changed' }))();
    expect(screen.getByRole('alert').textContent).toContain('What would be sent has changed');
    expect(screen.getByRole('alert').textContent).toContain('It changed since this dialog opened, so nothing was sent. Prepare the lookup again to see the current fields.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Prepare again' }));
    await waitFor(() => expect(calls.filter((call) => call.startsWith('prepare')).length).toBe(2));
  });

  it('says a lookup is already running, with Close only, also when it is the preparation that was refused', async () => {
    await sendRefused(refusal({ code: 'CONFLICT', reason: 'lookup-running' }))();
    expect(screen.getByRole('alert').textContent).toContain('A lookup is already running');
    expect(buttons()).toEqual(['Close', 'Close']);
  });

  it('says nothing was sent when the audit log could not record it, with Close only', async () => {
    await sendRefused(refusal({ code: 'AUDIT_UNAVAILABLE', sent: false }))();
    expect(screen.getByRole('alert').textContent).toContain('Nothing was sent');
    expect(screen.getByRole('alert').textContent).toContain('The audit log could not record this lookup, so it was not sent. Try again later, or ask an administrator.');
    expect(buttons()).toEqual(['Close', 'Close']);
  });
});

describe('while the request is in flight', () => {
  it('shows the sending state with the fields as sent, the host and the wait counting up, and Cancel stops waiting without a denial', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let clock = 0;
    const { calls, finished } = renderDialog([REGISTRY], { send: hangs }, { now: () => clock });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Send to lookup.example.test' }));
    await waitFor(() => expect(dialog().textContent).toContain('Sending…'));
    expect(dialog().textContent).toContain('Sending to lookup.example.test…');
    expect(dialog().textContent).toContain('Waiting for the answer · 0:00');
    expect(dialog().textContent).toContain('Cancel stops waiting for the answer. It cannot take back anything that has already been sent.');
    expect(within(dialog()).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['nameJordan Lee (synthetic)', 'countryUS']);
    clock = 4000;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(dialog().textContent).toContain('Waiting for the answer · 0:04');
    fireEvent.mouseDown(dialog().parentElement as HTMLElement);
    expect(finished).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.startsWith('deny'))).toEqual([]);
    vi.useRealTimers();
  });

  it('treats Cancel, Escape and the × as the cancel of the request: never a denial, whichever is used', async () => {
    for (const how of ['Cancel', 'Escape', 'Close']) {
      const { calls, unmount } = renderDialog([REGISTRY], { send: hangs });
      await ready();
      fireEvent.click(screen.getByRole('button', { name: 'Send to lookup.example.test' }));
      await waitFor(() => expect(dialog().textContent).toContain('Sending…'));
      if (how === 'Escape') fireEvent.keyDown(dialog(), { key: 'Escape' });
      else fireEvent.click(screen.getByRole('button', { name: how }));
      expect(calls.filter((call) => call.startsWith('deny'))).toEqual([]);
      unmount();
    }
  });
});

describe('the backend helper', () => {
  it('counts the approvals that are open', async () => {
    const made = backend([REGISTRY]);
    await made.client.lookupPrepare({ investigationId: 'i', destinationId: 'registry', ref: { entityType: 'C', stableId: '1' } });
    expect(made.open.size).toBe(1);
  });
});

describe('Tab with a chosen radio that is not the first', () => {
  it('goes round inside the dialog in both directions, a group of radios being one stop', async () => {
    renderDialog([REGISTRY, ADDRESS, COMPANY]);
    await ready();
    const user = userEvent.setup();
    await user.click(within(dialog()).getByRole('radio', { name: /Synthetic address check/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send to address.example.test' }).hasAttribute('disabled')).toBe(false));
    const checked = within(dialog()).getAllByRole('radio').find((radio) => (radio as HTMLInputElement).checked) as HTMLElement;
    checked.focus();
    await user.tab({ shift: true });
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Send to address.example.test' }));
    await user.tab();
    expect(document.activeElement).toBe(checked);
  });
});

describe('a person whose role does not allow lookups', () => {
  const NOTICE = 'Your role is Viewer. Viewers can explore, but cannot look up outside. Nothing was sent.';
  const WHILE_SENDING = 'Your role is Viewer. Viewers can explore, but cannot look up outside. You will be told whether the lookup you confirmed was sent.';

  function opened(behaviour?: Behaviour) {
    const access = accessOf();
    const made = backend([REGISTRY], behaviour);
    const finished = vi.fn<(panel: PanelState | undefined) => void>();
    render(<LookupDialog client={made.client} access={access} request={REQUEST} destinations={[REGISTRY]} finish={finished} />);
    return { access, made, finished };
  }
  const role = (access: ReturnType<typeof accessOf>, allowed: boolean): void => act(() => access.allowed.setState(allowed));
  const kinds = (made: ReturnType<typeof backend>): string[] => made.calls.map((call) => call.split(':')[0] ?? '');
  const confirm = async (): Promise<void> => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Send to lookup.example.test' }));
    await screen.findByRole('status');
  };
  /** The dialog says why and holds nothing of the lookup: no subject, no value, no way to send or prepare. */
  const expectOnlyTheReason = (text: string): void => {
    expect(within(dialog()).getByRole('alert').textContent).toContain(text);
    expect(buttons()).toEqual(['Close', 'Close']);
    expect(dialog().textContent).not.toContain('Jordan Lee');
    expect(within(dialog()).queryByRole('table')).toBeNull();
    expect(within(dialog()).queryByRole('status')).toBeNull();
  };

  it('ends a ready dialog with the reason and Close only, declines what was prepared, and stays ended when the role is given back', async () => {
    const { access, made } = opened();
    await ready();
    role(access, false);
    expectOnlyTheReason(NOTICE);
    await waitFor(() => expect(made.open.size).toBe(0));
    expect(kinds(made)).toEqual(['prepare', 'deny']);
    expect(access.reread).not.toHaveBeenCalled();
    role(access, true);
    expectOnlyTheReason(NOTICE);
    expect(kinds(made)).toEqual(['prepare', 'deny']);
  });

  it('declines an approval that arrives after the role stopped allowing lookups', async () => {
    const answer = deferred<ApiResult<LookupPrepareResponse>>();
    const { access, made } = opened({ prepare: () => answer.promise });
    await waitFor(() => expect(kinds(made)).toEqual(['prepare']));
    role(access, false);
    expectOnlyTheReason(NOTICE);
    await act(async () => answer.resolve({ ok: true, value: prepared(REGISTRY) }));
    await waitFor(() => expect(kinds(made)).toEqual(['prepare', 'deny']));
    expect(made.open.size).toBe(0);
  });

  it.each(['preparation', 'send'] as const)('says so when the server refuses the %s first, declines at once and has the record read again', async (step) => {
    const refused = () => fail(refusal({ code: 'ACCESS_DENIED', reason: 'lookup-not-allowed' }));
    const { access, made } = opened(step === 'send' ? { send: refused } : { prepare: refused });
    if (step === 'send') {
      await ready();
      fireEvent.click(screen.getByRole('button', { name: 'Send to lookup.example.test' }));
    }
    await within(dialog()).findByRole('alert');
    expectOnlyTheReason(NOTICE);
    await waitFor(() => expect(made.open.size).toBe(0));
    expect(access.reread).toHaveBeenCalledTimes(1);
  });

  it('reads the record again when a send is answered as changed, which the server also says to a person whose role just changed', async () => {
    const { access } = opened({ send: () => fail(server('CONFLICT', 'changed', { reason: 'lookup-changed' })) });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Send to lookup.example.test' }));
    await screen.findByRole('button', { name: 'Prepare again' });
    expect(access.reread).toHaveBeenCalledTimes(1);
    role(access, false);
    expectOnlyTheReason(NOTICE);
  });

  it('shows only the reason while a send is out, and afterwards says it was sent without showing the answer, also when the role was given back first', async () => {
    const answer = deferred<ApiResult<LookupSendResponse>>();
    const { access, finished } = opened({ send: () => answer.promise });
    await confirm();
    role(access, false);
    expectOnlyTheReason(WHILE_SENDING);
    role(access, true);
    expectOnlyTheReason(WHILE_SENDING);
    await act(async () => answer.resolve({ ok: true, value: found() }));
    const panel = finished.mock.calls[0]?.[0];
    expect(resultOf(panel)?.outcome).toEqual({ kind: 'withheld', dispatched: 'yes', byRole: true });
    expect(panel).not.toHaveProperty('subject');
  });

  it('sends nothing and prepares nothing when the role changes and is given back before the dialog is drawn again', async () => {
    const { access, made } = opened();
    await ready();
    const send = screen.getByRole('button', { name: 'Send to lookup.example.test' });
    act(() => {
      access.allowed.setState(false);
      access.allowed.setState(true);
      fireEvent.click(send);
    });
    expectOnlyTheReason(NOTICE);
    await waitFor(() => expect(made.open.size).toBe(0));
    expect(kinds(made)).toEqual(['prepare', 'deny']);
  });

  it('keeps the subject out of the panel of a send that fails after the role changed', async () => {
    const answer = deferred<ApiResult<LookupSendResponse>>();
    const { access, finished } = opened({ send: () => answer.promise });
    await confirm();
    role(access, false);
    await act(async () => answer.resolve({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }));
    const panel = finished.mock.calls[0]?.[0];
    expect(resultOf(panel)?.outcome).toEqual({ kind: 'no-answer' });
    expect(panel).not.toHaveProperty('subject');
  });

  it('says nothing was sent when the send that was out is refused', async () => {
    const answer = deferred<ApiResult<LookupSendResponse>>();
    const { access, made, finished } = opened({ send: () => answer.promise });
    await confirm();
    role(access, false);
    await act(async () => answer.resolve({ ok: false, failure: server('CONFLICT', 'changed', { reason: 'lookup-changed' }) }));
    expectOnlyTheReason(NOTICE);
    expect(finished).not.toHaveBeenCalled();
    await waitFor(() => expect(made.open.size).toBe(0));
  });

  it('stops waiting by Close, and says only that the lookup may have been sent', async () => {
    const { access, finished } = opened({ send: hangs });
    await confirm();
    role(access, false);
    await act(async () => fireEvent.click(within(dialog()).getAllByRole('button', { name: 'Close' })[1] as HTMLElement));
    await waitFor(() => expect(finished).toHaveBeenCalledTimes(1));
    const panel = finished.mock.calls[0]?.[0];
    expect(resultOf(panel)?.outcome).toEqual({ kind: 'cancelled-unknown' });
    expect(panel).not.toHaveProperty('subject');
  });
});
