import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { heldRecord, TAGS } from '../access/held-kit.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';
import { registerBuiltInSlots } from '../workspace/built-in-slots.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { key, result } from '../state/test-data.js';
import { INVESTIGATION_ID, namedView, rig, viewsServer } from './view-fixtures.js';

afterEach(cleanup);

const MADE = 'Widget X-1';

function shown() {
  const server = viewsServer([namedView(2, { name: MADE }), namedView(1, { name: 'First pass' })]);
  let waiting: Promise<void> | undefined;
  const listViews: ApiClient['listViews'] = async (...args) => {
    await waiting;
    return server.listViews(...args);
  };
  const base = clientWith({ me: me(), sources: [source('demo', { alias: 'fincrime' })] });
  const parts = rig({ base, listViews, renameView: server.renameView });
  const slots = createSlotRegistry();
  registerBuiltInSlots(slots);
  renderApp(`/explore/${INVESTIGATION_ID}`, parts.client, parts.state, slots);
  let reads = 0;
  return {
    ...parts,
    server,
    /** Keeps the list from answering until what is returned is called. */
    hold(): () => void {
      let release = (): void => undefined;
      waiting = new Promise((resolve) => (release = resolve));
      return () => release();
    },
    /** The investigation as read again under other access, with the first view answered under another name. */
    async readUnderOther(name: string): Promise<void> {
      server.views[0] = namedView(2, { name });
      const read = result('demo', ['A']);
      const held = parts.state.investigation.getState();
      await act(async () => {
        parts.state.replace({ id: INVESTIGATION_ID, sourceId: 'demo', record: held.record ?? (() => { throw new Error('no record'); })(), resultKeys: [key('demo')], nodeRefs: read.nodes.map((node) => node.ref), edgeRefs: [], access: `other-${(reads += 1)}` }, [{ key: key('demo'), result: read }]);
      });
    },
  };
}

/** The text of the page, and what names its controls. */
const everything = (): string => [document.body.textContent, ...[...document.body.querySelectorAll('[aria-label], input')].map((element) => element.getAttribute('aria-label') ?? (element as HTMLInputElement).value)].join(' ');

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Views/ }));
  await screen.findByRole('heading', { name: /^Views · / });
  return within(screen.getByRole('dialog', { name: /^Views/ }));
}

describe.each([
  ['has no tag', async (record: ReturnType<typeof heldRecord>) => record.change(undefined)],
  ['cannot be asked about', async (record: ReturnType<typeof heldRecord>) => (record.fail(), record.readAgain())],
])('the names of saved views while the source %s', (_what, lose) => {
  it('are in neither the Views panel nor its count, and come back', async () => {
    const user = userEvent.setup();
    const { state } = shown();
    const record = heldRecord(state, { sourceId: 'demo' });
    await open(user);
    await lose(record);
    expect(everything()).not.toContain(MADE);
    expect(everything()).not.toContain('First pass');
    expect(screen.getByRole('dialog', { name: 'Views' })).toBeTruthy();
    record.restore();
    await record.change(TAGS);
    await waitFor(() => expect(everything()).toContain(MADE));
    expect(screen.getByRole('heading', { name: 'Views · 2' })).toBeTruthy();
  });

  it('are not in the delete dialog', async () => {
    const user = userEvent.setup();
    const { state } = shown();
    const record = heldRecord(state, { sourceId: 'demo' });
    const panel = await open(user);
    await user.click(panel.getByRole('button', { name: `Delete ${MADE}` }));
    expect(screen.getByRole('dialog', { name: `Delete “${MADE}”?` })).toBeTruthy();
    await lose(record);
    expect(everything()).not.toContain(MADE);
    expect(screen.getByRole('dialog', { name: 'Delete view' })).toBeTruthy();
    record.restore();
    await record.change(TAGS);
    await waitFor(() => expect(screen.getByRole('dialog', { name: `Delete “${MADE}”?` })).toBeTruthy());
  });
});

describe('the names of saved views once the investigation is read under other access', () => {
  it('are asked for again, and the earlier ones are not drawn meanwhile', async () => {
    const user = userEvent.setup();
    const view = shown();
    const panel = await open(user);
    const release = view.hold();
    await view.readUnderOther('Investigation');
    expect(everything()).not.toContain(MADE);
    await act(async () => release());
    await waitFor(() => expect(panel.getByRole('button', { name: 'Delete Investigation' })).toBeTruthy());
    expect(everything()).not.toContain(MADE);
  });

  it('are not the ones of an earlier read when the panel is opened again', async () => {
    const user = userEvent.setup();
    const view = shown();
    await open(user);
    await user.keyboard('{Escape}');
    const release = view.hold();
    await view.readUnderOther('Investigation');
    await user.click(screen.getByRole('button', { name: /^Views/ }));
    expect(everything()).not.toContain(MADE);
    await act(async () => release());
    await waitFor(() => expect(everything()).toContain('Delete Investigation'));
  });

  it('follow into the delete dialog, and the confirm of a restore closes', async () => {
    const user = userEvent.setup();
    const view = shown();
    const panel = await open(user);
    await user.click(panel.getByRole('button', { name: `Delete ${MADE}` }));
    await view.readUnderOther('Investigation');
    await waitFor(() => expect(everything()).not.toContain(MADE));
    await user.keyboard('{Escape}');
    await user.click(panel.getByRole('button', { name: `Restore Investigation into draft` }));
    expect(screen.getByRole('dialog', { name: 'Replace your draft?' }).textContent).toContain('Investigation');
    await view.readUnderOther(MADE);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Replace your draft?' })).toBeNull());
  });

  it('take the place of the earlier one in a rename field nothing was typed in', async () => {
    const user = userEvent.setup();
    const view = shown();
    const panel = await open(user);
    await user.click(panel.getByRole('button', { name: `Rename ${MADE}` }));
    await view.readUnderOther('Investigation');
    await waitFor(() => expect((panel.getByRole('textbox', { name: 'Name of Investigation' }) as HTMLInputElement).value).toBe('Investigation'));
    expect(everything()).not.toContain(MADE);
    await user.click(panel.getByRole('button', { name: 'Save name' }));
    expect(view.server.renamed).toEqual([]);
    expect(panel.queryByRole('textbox')).toBeNull();
  });
});

describe('a rename that changes nothing', () => {
  it('writes nothing, as the name shown may not be the name kept', async () => {
    const user = userEvent.setup();
    const view = shown();
    const panel = await open(user);
    await user.click(panel.getByRole('button', { name: `Rename ${MADE}` }));
    await user.type(panel.getByRole('textbox', { name: `Name of ${MADE}` }), '{Enter}');
    expect(view.server.renamed).toEqual([]);
    expect(panel.queryByRole('textbox')).toBeNull();
  });
});
