import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AskAnswer, TemplateRunResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { bindAskPanel } from '../ask/ask-binder.js';
import { okRun } from '../patterns/patterns-kit.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { createPanelRegistry, type PanelEntry } from '../workspace/panel-registry.js';
import { createToolRegistry, ToolsProvider } from '../workspace/tool-registry.js';
import { ACCESS_CHANGED_LINE, LEFT_OUT_LINE, UNCHECKED_LINE } from './copy.js';
import { ACCESS, heldRecord, OTHER_ALLOWANCE, TAGS, under } from './held-kit.js';
import { refReads } from './held-restricted-kit.js';

const unbind: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of unbind.splice(0)) stop();
});

const cited = (key: string, stableId: string) => ({ key, element: { sourceId: 'a', entityType: 'kind-a', stableId }, type: 'kind-a', title: stableId });

const answer = (result: TemplateRunResponse = okRun(['acc-2']), sentences?: { text: string; cites: string[] }[], shape: object = { templateId: 'shared-attribute', result }): AskAnswer =>
  ({ answered: { intent: 'shared-devices', entities: { account: 'acc-1' }, outcome: 'complete', result: shape, ...(sentences === undefined ? {} : { summary: { sentences, citations: [cited('c1', 'acc-2')] } }) } }) as AskAnswer;

function harness(options: { readonly restricted?: boolean; readonly answer?: AskAnswer } = {}) {
  const state: ClientState = createClientState();
  state.bindSource('a');
  const record = heldRecord(state, { restricted: options.restricted ?? true });
  const reads = refReads();
  const panels = createPanelRegistry();
  let registered: PanelEntry | undefined;
  unbind.push(bindAskPanel(state, { ...panels, register: (panel) => ((registered = panel), () => (registered = undefined)) }));
  const client = fakeClient({ ask: async () => ({ ok: true, value: under(options.answer ?? answer(), TAGS) }), askContinue: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }), readRefs: reads.readRefs });
  const Content = () => {
    const Panel = registered?.content;
    return Panel === undefined ? null : <Panel />;
  };
  let view: ReturnType<typeof render> | undefined;
  const open = async (): Promise<void> => {
    await act(async () => state.presentation.setAskOpen(true));
    await act(async () => {
      view = render(
        <ApiClientProvider client={client}>
          <ClientStateProvider state={state}>
            <ToolsProvider registry={createToolRegistry()}>{record.within(<Content />)}</ToolsProvider>
          </ClientStateProvider>
        </ApiClientProvider>,
      );
    });
  };
  const close = async (): Promise<void> => {
    await act(async () => {
      view?.unmount();
      state.presentation.setAskOpen(false);
    });
  };
  return {
    record,
    reads,
    open,
    close,
    async answered(): Promise<void> {
      await open();
      await userEvent.type(screen.getByLabelText('Your question'), 'who shares a device?{Enter}');
    },
    async reopen(): Promise<void> {
      await close();
      await open();
    },
    async tryAgain(): Promise<void> {
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    },
  };
}

const shown = () => screen.queryByText('Values taken from your question');
const line = (text: string) => screen.queryByText(text, { selector: '.held-notice p' });
const figure = () => document.querySelector('.ask-count-figure');

describe('an Ask answer shown again to a person for whom a type is restricted', () => {
  it('is read by reference first, and is shown without its figure', async () => {
    const h = harness();
    await h.answered();
    expect(figure()).not.toBeNull();
    expect(h.reads.calls).toEqual([]);
    await h.reopen();
    expect(shown()).not.toBeNull();
    expect(figure()).toBeNull();
    expect(h.reads.calls).toHaveLength(1);
    expect(h.reads.calls[0]?.entities.map((ref) => ref.stableId).sort()).toEqual(['acc-1', 'acc-2', 'dev-1']);
    expect(screen.queryByText(LEFT_OUT_LINE)).toBeNull();
  });

  it.each(['gives no tag', 'cannot be read'])('is left with a line and Try again when the record %s while the reads are out', async (what) => {
    const h = harness();
    await h.answered();
    const release = h.reads.hold();
    await h.reopen();
    if (what === 'gives no tag') await h.record.change(undefined);
    else {
      h.record.fail();
      await h.record.readAgain();
    }
    await act(async () => release());
    expect(shown()).toBeNull();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    if (what === 'gives no tag') await h.record.change(TAGS);
    else {
      h.record.restore();
      await h.tryAgain();
    }
    await act(async () => undefined);
    expect(shown()).not.toBeNull();
  });

  it('draws no total of the rows of a file query, nor on its button', async () => {
    const h = harness({ answer: answer(undefined, undefined, { templateId: 'file-query', result: okRun(['acc-2']) }) });
    await h.answered();
    expect(screen.getByRole('heading', { name: /^Rows · \d+ shown$/ })).toBeTruthy();
    await h.reopen();
    expect(screen.getByRole('heading', { name: 'Rows' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add to graph' })).toBeTruthy();
  });

  it('draws nothing while the reads are out', async () => {
    const h = harness();
    await h.answered();
    const release = h.reads.hold();
    await h.reopen();
    expect(shown()).toBeNull();
    await act(async () => release());
    expect(shown()).not.toBeNull();
  });

  it('is gone, and stays gone, when something it names no longer resolves', async () => {
    const h = harness();
    await h.answered();
    h.reads.remove('dev-1');
    await h.reopen();
    expect(shown()).toBeNull();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await h.reopen();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    expect(h.reads.calls).toHaveLength(1);
  });

  it('is gone without a read when it names more than a check reads', async () => {
    const h = harness({ answer: answer(okRun(Array.from({ length: 301 }, (_, index) => `acc-${index + 2}`))) });
    await h.answered();
    await h.reopen();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    expect(h.reads.calls).toEqual([]);
  });

  it.each(['SOURCE_UNAVAILABLE', 'AUDIT_UNAVAILABLE'])('is kept but not drawn when a read answers %s, and checked again on Try again', async (code) => {
    const h = harness();
    await h.answered();
    h.reads.fail(code);
    await h.reopen();
    expect(shown()).toBeNull();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    h.reads.fail(undefined);
    await h.tryAgain();
    expect(shown()).not.toBeNull();
  });

  it('is checked once more when a read is under another access, and is not shown after a second difference', async () => {
    const h = harness();
    await h.answered();
    h.reads.under('y'.repeat(43));
    await h.reopen();
    expect(h.reads.calls).toHaveLength(2);
    expect(shown()).toBeNull();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    h.reads.under(ACCESS);
    await h.tryAgain();
    expect(shown()).not.toBeNull();
  });

  it('is shown when the record, read once more, gives the access the reads were under', async () => {
    const h = harness();
    await h.answered();
    h.reads.under('y'.repeat(43));
    const release = h.reads.hold();
    await h.reopen();
    h.record.moveAccess('y'.repeat(43));
    await act(async () => release());
    expect(shown()).not.toBeNull();
    expect(h.reads.calls).toHaveLength(2);
  });

  it('is dropped with the changed line when access changes while it is being checked', async () => {
    const h = harness();
    await h.answered();
    const release = h.reads.hold();
    await h.reopen();
    await h.record.change(OTHER_ALLOWANCE);
    await act(async () => release());
    expect(shown()).toBeNull();
    expect(line(ACCESS_CHANGED_LINE)).toBeTruthy();
  });

  it('leaves out a sentence with a number and says so, and says nothing where none is left out', async () => {
    const h = harness({
      answer: answer(okRun(['acc-2']), [
        { text: 'The account acc-2 uses the device.', cites: ['c1'] },
        { text: 'Three accounts share it.', cites: ['c1'] },
      ]),
    });
    await h.answered();
    expect(screen.getByText(/Three accounts share it/)).toBeTruthy();
    await h.reopen();
    expect(screen.getByText(/The account acc-2 uses the device/)).toBeTruthy();
    expect(screen.queryByText(/Three accounts share it/)).toBeNull();
    expect(screen.getByText(LEFT_OUT_LINE)).toBeTruthy();
  });

  it('reads nothing where no type is restricted, and keeps its figure', async () => {
    const h = harness({ restricted: false });
    await h.answered();
    await h.reopen();
    expect(figure()).not.toBeNull();
    expect(h.reads.calls).toEqual([]);
  });

  it('is kept without a read while the record gives the source no tag, and is checked once it does', async () => {
    const h = harness();
    await h.answered();
    await h.close();
    await h.record.change(undefined);
    await h.open();
    expect(shown()).toBeNull();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    expect(h.reads.calls).toEqual([]);
    await h.record.change(TAGS);
    expect(shown()).not.toBeNull();
    expect(figure()).toBeNull();
    expect(h.reads.calls).toHaveLength(1);
  });
});

describe('what an Ask stage holds besides an answer', () => {
  const REFUSED: AskAnswer = {
    refused: {
      cause: 'value-not-fit',
      sentence: 'A held sentence of the refusal.',
      intent: 'shared-devices',
      valueNotFit: { kind: 'other-type', needed: 'kind-b', found: 'kind-a', citation: { ref: { sourceId: 'a', entityType: 'kind-a', stableId: 'acc-9' }, title: 'the-held-title', type: 'kind-a' } },
    },
  };
  const HEAVY: AskAnswer = {
    answered: { intent: 'paths-between', entities: { first: 'a', second: 'z' }, outcome: 'partial', continueToken: 'ctk_abc', result: { templateId: 'shortest-paths', result: { status: 'heavy', estimate: { quality: 'lowerBound', value: 500, scope: 'paths:estimate' }, threshold: 500, continueLimit: 25, warnings: [] } } },
  };
  const title = () => screen.queryByText(/the-held-title/);

  it('drops a refusal that names an element when the source allows something else', async () => {
    const h = harness({ restricted: false, answer: REFUSED });
    await h.answered();
    expect(title()).not.toBeNull();
    await h.record.change(OTHER_ALLOWANCE);
    expect(title()).toBeNull();
    expect(line(ACCESS_CHANGED_LINE)).not.toBeNull();
  });

  it('reads the element a refusal names before showing it again, and drops it once it does not resolve', async () => {
    const h = harness({ answer: REFUSED });
    await h.answered();
    h.reads.remove('acc-9');
    await h.reopen();
    expect(h.reads.calls[0]?.entities.map((ref) => ref.stableId)).toEqual(['acc-9']);
    expect(title()).toBeNull();
    expect(line(UNCHECKED_LINE)).not.toBeNull();
  });

  it('drops a heavy stop, whose figure cannot be checked, when a restricted person is shown it again', async () => {
    const h = harness({ answer: HEAVY });
    await h.answered();
    expect(screen.getByText('≥ 500 matches')).toBeTruthy();
    await h.reopen();
    expect(screen.queryByText('≥ 500 matches')).toBeNull();
    expect(line(UNCHECKED_LINE)).not.toBeNull();
    expect(h.reads.calls).toEqual([]);
  });

  it('judges an answer again after a spell in which nothing could be compared, whatever it passed before', async () => {
    const h = harness();
    await h.answered();
    await h.reopen();
    expect(h.reads.calls).toHaveLength(1);
    h.record.fail();
    await h.record.readAgain();
    expect(shown()).toBeNull();
    h.reads.remove('acc-2');
    h.record.restore();
    await h.record.readAgain();
    expect(h.reads.calls).toHaveLength(2);
    expect(shown()).toBeNull();
    expect(line(UNCHECKED_LINE)).not.toBeNull();
  });
});

describe('what was taken off the screen, and a source that then gives no tag', () => {
  it('is not drawn again after a spell in which the record could not be read', async () => {
    const h = harness({ restricted: false });
    await h.answered();
    h.record.fail();
    await h.record.readAgain();
    expect(shown()).toBeNull();
    h.record.restore();
    await h.record.change(undefined);
    expect(shown()).toBeNull();
    expect(line(UNCHECKED_LINE)).not.toBeNull();
    await h.record.change(TAGS);
    expect(shown()).not.toBeNull();
  });

  it('shows the failure of each continue while the panel stays open, though the stop it keeps cannot be checked', async () => {
    const h = harness({ answer: { answered: { intent: 'paths-between', entities: { first: 'a', second: 'z' }, outcome: 'partial', continueToken: 'ctk_abc', result: { templateId: 'shortest-paths', result: { status: 'heavy', estimate: { quality: 'lowerBound', value: 500, scope: 'paths:estimate' }, threshold: 500, continueLimit: 25, warnings: [] } } } } });
    await h.answered();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(line(UNCHECKED_LINE)).toBeNull();
    await h.reopen();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(line(UNCHECKED_LINE)).not.toBeNull();
  });
});
