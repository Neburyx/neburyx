import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { definitionOk, okRun, openBuiltIn, patternsWorkspace, PREVIEW, selectAccount, setNumber, settle } from '../patterns/patterns-kit.js';
import { ran, runWorkspace } from '../patterns/run/run-kit.js';
import { me } from '../test-utils.js';
import { UNCHECKED_LINE } from './copy.js';
import { heldRecord, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const signedIn = me({ identityMode: 'user_based', sources: [under({ sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true }, TAGS)] });

/** The result of a pattern the person built, on the page. */
async function built() {
  const runs = vi.fn(async () => ({ ok: true as const, value: under(definitionOk(['acc-2']), TAGS) }));
  const kit = await runWorkspace({ me: signedIn, preview: async () => ({ ok: true, value: under({ status: 'ok', preview: PREVIEW }, TAGS) }), runDefinition: runs });
  const record = heldRecord(kit.state);
  await settle();
  await ran();
  return { record, runs: () => runs.mock.calls.length, shown: () => screen.queryByRole('button', { name: 'Edit pattern' }) };
}

/** The result of a built-in pattern, on the page. */
async function builtIn() {
  const runs = vi.fn(async () => ({ ok: true as const, value: under(okRun(['acc-2']), TAGS) }));
  const kit = await patternsWorkspace({ me: signedIn, run: runs });
  const record = heldRecord(kit.state);
  await settle();
  await openBuiltIn();
  selectAccount(kit.state, 'acc-1');
  setNumber('Max matching accounts', '100');
  await userEvent.click(screen.getByRole('button', { name: 'Run pattern' }));
  await settle();
  return { record, runs: () => runs.mock.calls.length, shown: () => screen.queryByRole('table') };
}

describe('a pattern result on the page, when the source turns out to be another', () => {
  it.each([
    ['a pattern the person built', built],
    ['a built-in pattern', builtIn],
  ])('drops the result of %s with the line that it could not be checked, and runs nothing', async (_name, open) => {
    const h = await open();
    expect(h.shown()).not.toBeNull();
    await h.record.change(OTHER_IDENTITY);
    await settle();
    expect(h.shown()).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE)).toBeTruthy();
    // dropped, so it does not come back with the tags it was made under
    await h.record.change(TAGS);
    await settle();
    expect(h.shown()).toBeNull();
    expect(h.runs()).toBe(1);
  });
});
