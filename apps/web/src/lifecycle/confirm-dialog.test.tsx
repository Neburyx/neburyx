import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ConfirmDialog } from './confirm-dialog.js';

afterEach(cleanup);

const dialog = (busy: boolean, message?: string) => (
  <ConfirmDialog title="Delete it?" confirmLabel="Delete" busyLabel="Deleting" busy={busy} canConfirm initialFocus="cancel" lockWhileBusy onConfirm={() => {}} onClose={() => {}} {...(message === undefined ? {} : { message })}>
    <input aria-label="Reason" />
  </ConfirmDialog>
);

// jsdom keeps the focus on a button that is turned off, where a browser drops it to the page; it cannot blur one either, so the drop comes first
const dropFocus = () => (document.activeElement as HTMLElement).blur();

describe('the focus of a dialog after its call', () => {
  it('goes to Cancel where the call left it on the page', () => {
    const view = render(dialog(false));
    screen.getByRole('button', { name: 'Delete' }).focus();
    dropFocus();
    view.rerender(dialog(true));
    expect(document.activeElement).toBe(document.body);
    view.rerender(dialog(false, 'Not saved.'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('alert').textContent).toBe('Not saved.');
  });

  it('stays where the person moved it inside the dialog meanwhile', () => {
    const view = render(dialog(false));
    view.rerender(dialog(true));
    screen.getByRole('textbox', { name: 'Reason' }).focus();
    view.rerender(dialog(false));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Reason' }));
  });

  it('is not moved where no call has ended', () => {
    const view = render(dialog(false));
    dropFocus();
    view.rerender(dialog(false, 'Not saved.'));
    expect(document.activeElement).toBe(document.body);
  });
});
