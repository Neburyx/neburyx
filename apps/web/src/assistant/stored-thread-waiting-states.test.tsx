import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantThreadResponse } from '@neburyx/contracts';
import { READ_WAIT_MS } from '../api/read-wait.js';
import { drawn, end, ENDINGS, expectBlock, held, press, timesSaid } from '../waiting-kit.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { installFakeBroadcastChannel } from '../windows/fake-broadcast.js';
import { forgetOpenedWindows } from '../windows/pop-out.js';
import { bindAssistantPanel } from './assistant-binder.js';
import { harness, REFUSE } from './assistant-kit.js';
import { ASSISTANT_COPY } from './copy.js';

let restore: () => void = () => undefined;
let unbind: () => void = () => undefined;
beforeEach(() => {
  vi.useFakeTimers();
  restore = installFakeBroadcastChannel();
});
afterEach(() => {
  cleanup();
  unbind();
  unbind = () => undefined;
  forgetOpenedWindows();
  restore();
  vi.useRealTimers();
});

const SENTENCE = ASSISTANT_COPY.storedLoading;
const thread: AssistantThreadResponse = { turns: [{ id: '0192f000-0000-7000-8000-0000000000a1', seq: 1, at: '2026-11-18T10:00:00.000Z', route: 'ask', outcome: 'answered', intent: 'shared-devices', citedElements: 3, steps: 1 }], earlierTurns: 0, previousThreadClearedAt: null, epoch: 0 };

async function open() {
  const reads = held<AssistantThreadResponse>();
  const h = harness(async () => ({ ok: true, value: REFUSE }), 1000, (_id, signal) => reads.read(signal));
  unbind = bindAssistantPanel(h.state, createPanelRegistry(), h.session);
  render(h.tree());
  await drawn();
  return reads;
}

const body = () => document.querySelector('.assistant-body') as HTMLElement;

describe('the stored Assistant thread while it is read', () => {
  it.each(ENDINGS)('says so once over hidden skeleton turns, and stops on: %s', async (how) => {
    const reads = await open();
    const waiting = () => {
      const block = expectBlock(SENTENCE, body());
      expect(block.querySelectorAll('.skeleton-turn')).toHaveLength(2);
      expect(timesSaid(SENTENCE)).toBe(1);
    };
    waiting();
    await end(how, reads.calls[0], thread, READ_WAIT_MS, waiting);
    expect(timesSaid(SENTENCE)).toBe(0);
    expect(body().querySelector('.loading-block, .loading-shape, [aria-busy="true"]')).toBeNull();
    if (how === 'answer') expect(document.querySelectorAll('.assistant-stored-row')).toHaveLength(1);
    else expect(screen.getByText(ASSISTANT_COPY.storedFailed)).toBeTruthy();
  });

  it('draws the wait again for the read of Try again', async () => {
    const reads = await open();
    await end('failure', reads.calls[0], thread, READ_WAIT_MS, () => undefined);
    await press(screen.getByRole('button', { name: ASSISTANT_COPY.tryAgain }));
    expectBlock(SENTENCE, body());
    expect(reads.calls).toHaveLength(2);
  });
});

describe('a stored answer that could not be checked', () => {
  const stored = (seq: number, over: Partial<AssistantThreadResponse['turns'][number]>) => ({ id: `0192f000-0000-7000-8000-0000000000b${String(seq)}`, seq, at: '2026-11-18T10:00:00.000Z', route: 'view' as const, outcome: 'answered' as const, question: `Question ${String(seq)}?`, ...over });
  const of = (...turns: AssistantThreadResponse['turns']): AssistantThreadResponse => ({ turns, earlierTurns: 0, previousThreadClearedAt: null, epoch: 0 });
  const sentence = { blocks: [{ kind: 'sentences' as const, items: [{ item: { state: 'text' as const, text: 'Jordan is listed.' }, cites: [] }] }] };
  const buttons = () => screen.queryAllByRole('button', { name: ASSISTANT_COPY.tryAgain });

  it('draws the question and the one line, with Try again only where the server offers it, and one press checks every one again', async () => {
    const reads = await open();
    await end('answer', reads.calls[0], of(stored(1, { unchecked: true }), stored(2, { unchecked: true, retry: true }), stored(3, { unchecked: true })), READ_WAIT_MS, () => undefined);
    expect(timesSaid(ASSISTANT_COPY.storedUnchecked)).toBe(3);
    expect(screen.getByText('Question 1?')).toBeTruthy();
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0]?.closest('[data-stored-turn]')?.getAttribute('data-stored-turn')).toBe('2');

    await press(buttons()[0] as HTMLElement);
    expect(reads.calls).toHaveLength(2);
    expect(buttons()[0]).toHaveProperty('disabled', true);
    expect(document.activeElement?.getAttribute('data-stored-turn')).toBe('2');
    await end('answer', reads.calls[1], of(stored(1, { answer: sentence }), stored(2, { accessChanged: true }), stored(3, { unchecked: true })), READ_WAIT_MS, () => undefined);
    expect(screen.getByText('Jordan is listed.')).toBeTruthy();
    expect(screen.getByText(ASSISTANT_COPY.storedAccessChanged)).toBeTruthy();
    expect(timesSaid(ASSISTANT_COPY.storedUnchecked)).toBe(1);
    expect(buttons()).toHaveLength(0);
  });

  it('keeps the button where the check again fails', async () => {
    const reads = await open();
    await end('answer', reads.calls[0], of(stored(1, { unchecked: true, retry: true })), READ_WAIT_MS, () => undefined);
    await press(buttons()[0] as HTMLElement);
    await end('failure', reads.calls[1], of(), READ_WAIT_MS, () => undefined);
    expect(buttons()[0]).toHaveProperty('disabled', false);
  });

  it('says that part of an answer is left out, with what is left of it or alone', async () => {
    const reads = await open();
    await end('answer', reads.calls[0], of(stored(1, { answer: sentence, leftOut: true }), stored(2, { leftOut: true }), stored(3, { answer: sentence })), READ_WAIT_MS, () => undefined);
    expect(timesSaid(ASSISTANT_COPY.storedLeftOut)).toBe(2);
    expect(timesSaid('Jordan is listed.')).toBe(2);
    expect(document.querySelectorAll('.assistant-stored-row')).toHaveLength(0);
  });
});
