import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADDRESS, COMPANY, destination, prepared, REGISTRY } from './lookup-fixtures.js';
import { backend, deferred, fail, hangs, ok, renderDialog, server } from './lookup-test-rig.js';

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
    expect(text).toContain('Only these fields go, to this destination. No account numbers, no relationships and no other investigation details.');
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
    const { finished, unmount } = renderDialog([REGISTRY], {}, { request: { investigationId: 'inv-1', ref: { entityType: 'Registrant', stableId: 'C-1' }, mask: false, subject: { title: 'Jordan Lee (synthetic)', kind: 'Registrant' }, returnTo: trigger } });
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

  it('puts the server\'s own sentence in the notice where the server gives one for a refusal of the investigation', async () => {
    renderDialog([REGISTRY], { prepare: () => fail(server('CONFLICT', 'This investigation is closed, so nothing can be looked up.', { reason: 'investigation-read-only', status: 'closed' })) });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('This investigation is closed, so nothing can be looked up.'));
  });

  it.each([
    ['a closed investigation', server('CONFLICT', 'This investigation is closed.', { reason: 'investigation-read-only', status: 'closed' })],
    ['an archived investigation', server('CONFLICT', 'This investigation is archived.', { reason: 'investigation-read-only', status: 'archived' })],
    ['a source that was re-pointed', server('CONFLICT', 'The source of this investigation changed.', { reason: 'source-changed', sourceState: 'repointed' })],
    ['a source that is no longer configured', server('CONFLICT', 'The source of this investigation is gone.', { reason: 'source-changed', sourceState: 'removed' })],
    ['a source that cannot be reached', server('SOURCE_UNAVAILABLE', 'The source cannot be reached just now.', { reason: 'source-unreachable', retryAfterMs: 1000 })],
    ['an entity this destination does not take', server('INVALID_REQUEST', 'This destination does not take this entity.', { reason: 'lookup-entity-not-taken' })],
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
    renderDialog([REGISTRY], { prepare: () => fail(server('CONFLICT', 'x', { reason: 'lookup-running' })) });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('A lookup is already running'));
    expect(buttons()).toEqual(['Close', 'Close']);
  });

  it('says no field can be sent, with every field as not sent and Send disabled', async () => {
    renderDialog([REGISTRY], { prepare: () => fail(server('INVALID_REQUEST', 'None.', { reason: 'lookup-nothing-to-send' })) });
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
  const sendRefused = (failure: ReturnType<typeof server>) => async () => {
    const made = renderDialog([REGISTRY], { send: () => fail(failure) });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Send to lookup.example.test' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    return made;
  };

  it('says the approval expired, with the minutes the answer names, and offers Close and Prepare again', async () => {
    await sendRefused(server('CONFLICT', 'x', { reason: 'lookup-approval-expired', approvalMinutes: 20 }))();
    expect(screen.getByRole('alert').textContent).toContain('This approval has expired');
    expect(screen.getByRole('alert').textContent).toContain('An approval lasts 20 minutes. Nothing was sent. Prepare the lookup again to see what would be sent now.');
    expect(buttons()).toEqual(['Close', 'Close', 'Prepare again']);
  });

  it('says it was used, and that what would be sent changed, without saying what changed', async () => {
    await sendRefused(server('CONFLICT', 'x', { reason: 'lookup-approval-used' }))();
    expect(screen.getByRole('alert').textContent).toContain('This approval was already used');
    expect(screen.getByRole('alert').textContent).toContain('This lookup was already sent. A new lookup needs a new approval. Prepare it again to see what would be sent now.');
  });

  it('says what would be sent has changed with the one sentence, and Prepare again prepares and shows the new payload', async () => {
    const { calls } = await sendRefused(server('CONFLICT', 'x', { reason: 'lookup-changed' }))();
    expect(screen.getByRole('alert').textContent).toContain('What would be sent has changed');
    expect(screen.getByRole('alert').textContent).toContain('It changed since this dialog opened, so nothing was sent. Prepare the lookup again to see the current fields.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Prepare again' }));
    await waitFor(() => expect(calls.filter((call) => call.startsWith('prepare')).length).toBe(2));
  });

  it('says a lookup is already running, with Close only, also when it is the preparation that was refused', async () => {
    await sendRefused(server('CONFLICT', 'x', { reason: 'lookup-running' }))();
    expect(screen.getByRole('alert').textContent).toContain('A lookup is already running');
    expect(buttons()).toEqual(['Close', 'Close']);
  });

  it('says nothing was sent when the audit log could not record it, with Close only', async () => {
    await sendRefused(server('AUDIT_UNAVAILABLE', 'x', { sent: false }))();
    expect(screen.getByRole('alert').textContent).toContain('Nothing was sent');
    expect(screen.getByRole('alert').textContent).toContain('The audit log could not record this lookup, so it was not sent. Try again later, or ask an administrator.');
    expect(buttons()).toEqual(['Close', 'Close']);
  });
});

describe('while the request is in flight', () => {
  it('shows the sent state with the fields as sent, the host and the wait counting up, and Cancel stops waiting without a denial', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let clock = 0;
    const { calls, finished } = renderDialog([REGISTRY], { send: hangs }, { now: () => clock });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Send to lookup.example.test' }));
    await waitFor(() => expect(dialog().textContent).toContain('The lookup has been sent.'));
    expect(dialog().textContent).toContain('Sending to lookup.example.test…');
    expect(dialog().textContent).toContain('Waiting for the answer · 0:00');
    expect(dialog().textContent).toContain('Cancel stops waiting for the answer. It cannot take back what has already been sent.');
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
      await waitFor(() => expect(dialog().textContent).toContain('The lookup has been sent.'));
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
