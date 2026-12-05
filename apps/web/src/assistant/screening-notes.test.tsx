import { ScreeningHostContext } from './screening-notes.js';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ASSISTANT_NOT_ANSWERED_SENTENCE, ASSISTANT_REFUSAL_SENTENCES, SCREENING_LINE, type AssistantThreadResponse, type AssistantTurnAnswer } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { harness, REFUSE, typeAndSend } from './assistant-kit.js';
import { ASSISTANT_COPY } from './copy.js';

afterEach(cleanup);

const ok = <T,>(value: T): ApiResult<T> => ({ ok: true, value });
const FIRST = '11111111-1111-4111-8111-111111111111';
const SECOND = '22222222-2222-4222-8222-222222222222';
const note = (screeningId: string) => ({ screeningId, line: SCREENING_LINE });
const NOT_ANSWERED: AssistantTurnAnswer = { status: 'not-answered', route: 'view', sentence: ASSISTANT_NOT_ANSWERED_SENTENCE };

describe('the Assistant message of a turn in which screening ran', () => {
  it('shows the Server-authored chip, the server\'s fixed line and Open screening, and opens the panel for that ID', async () => {
    const user = userEvent.setup();
    const h = harness(async () => ok({ ...REFUSE, screenings: [note(FIRST)] } as AssistantTurnAnswer));
    render(h.tree());
    await typeAndSend('did you screen these entities?');
    expect(await screen.findByText(SCREENING_LINE)).toBeTruthy();
    expect(screen.getByText(ASSISTANT_COPY.serverAuthored)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: ASSISTANT_COPY.openScreening }));
    expect(h.state.presentation.view.getState().screeningId).toBe(FIRST);
    expect(h.state.presentation.view.getState().assistantOpen).toBe(false);
  });

  it('says the fixed copy of the variant the server names, in place of the plain line', async () => {
    const h = harness(async () => ok({ ...REFUSE, screenings: [{ ...note(FIRST), variant: 'nothing-compared' }] } as AssistantTurnAnswer));
    render(h.tree());
    await typeAndSend('did you screen these entities?');
    expect(await screen.findByText(ASSISTANT_COPY.screeningNothingCompared)).toBeTruthy();
    expect(screen.queryByText(SCREENING_LINE)).toBeNull();
  });

  it('keeps the line but draws no Open screening where there is no panel to open it in (the full-page Assistant)', async () => {
    const h = harness(async () => ok({ ...REFUSE, screenings: [note(FIRST)] } as AssistantTurnAnswer));
    render(<ScreeningHostContext.Provider value={false}>{h.tree()}</ScreeningHostContext.Provider>);
    await typeAndSend('did you screen these entities?');
    expect(await screen.findByText(SCREENING_LINE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ASSISTANT_COPY.openScreening })).toBeNull();
  });

  it('draws a not-answered turn that ran a screening as the server message alone: no Not answered card, no sentence of it, and the line takes the focus', async () => {
    const h = harness(async () => ok({ ...NOT_ANSWERED, screenings: [note(FIRST)] } as AssistantTurnAnswer));
    render(h.tree());
    await typeAndSend('screen these');
    const line = await screen.findByText(SCREENING_LINE);
    expect(screen.queryByText(ASSISTANT_NOT_ANSWERED_SENTENCE)).toBeNull();
    expect(screen.queryByText(ASSISTANT_COPY.notAnswered)).toBeNull();
    expect(screen.getByText(ASSISTANT_COPY.serverAuthored)).toBeTruthy();
    expect(screen.getByRole('button', { name: ASSISTANT_COPY.openScreening })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it('draws the fixed copy of the variant alone when nothing could be compared and no answer was kept', async () => {
    const h = harness(async () => ok({ ...NOT_ANSWERED, screenings: [{ ...note(FIRST), variant: 'nothing-compared' }] } as AssistantTurnAnswer));
    render(h.tree());
    await typeAndSend('screen these');
    expect(await screen.findByText(ASSISTANT_COPY.screeningNothingCompared)).toBeTruthy();
    expect(screen.queryByText(ASSISTANT_NOT_ANSWERED_SENTENCE)).toBeNull();
    expect(screen.queryByText(ASSISTANT_COPY.notAnswered)).toBeNull();
  });

  it('keeps the sentences of a turn that has an answer and adds the message under them', async () => {
    const h = harness(async () => ok({ ...REFUSE, screenings: [note(FIRST)] } as AssistantTurnAnswer));
    render(h.tree());
    await typeAndSend('screen these');
    expect(await screen.findByText(SCREENING_LINE)).toBeTruthy();
    expect(screen.queryByText(ASSISTANT_NOT_ANSWERED_SENTENCE)).toBeNull();
    expect(screen.getByText(ASSISTANT_REFUSAL_SENTENCES.verdict)).toBeTruthy();
  });

  it('shows no message and no action for a turn that carries no screening ID', async () => {
    const h = harness(async () => ok(NOT_ANSWERED));
    render(h.tree());
    await typeAndSend('who is this?');
    expect(await screen.findByText(ASSISTANT_NOT_ANSWERED_SENTENCE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ASSISTANT_COPY.openScreening })).toBeNull();
    expect(screen.queryByText(SCREENING_LINE)).toBeNull();
  });

  it('points to every screening a turn ran, each by its own ID', async () => {
    const user = userEvent.setup();
    const h = harness(async () => ok({ ...NOT_ANSWERED, screenings: [note(FIRST), note(SECOND)] } as AssistantTurnAnswer));
    render(h.tree());
    await typeAndSend('screen both');
    const buttons = await screen.findAllByRole('button', { name: ASSISTANT_COPY.openScreening });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[1] as HTMLElement);
    expect(h.state.presentation.view.getState().screeningId).toBe(SECOND);
  });

  it('draws a stored turn the server marked as the screening message alone as the notes alone, even when the stored sentence is withheld, and draws an old stored turn without the mark as stored', async () => {
    const turn = (seq: number, sentence: object, extra: object) => ({ id: `0192f000-0000-7000-8000-00000000000${seq}`, seq, at: '2026-11-18T10:00:00.000Z', route: 'view', outcome: 'refused', question: `Question ${seq}`, citedElements: 0, steps: 0, answer: { screenings: [note(FIRST)], ...extra, blocks: [{ kind: 'refusal', sentence }] } });
    const stored = {
      turns: [turn(1, { state: 'withheld' }, { screeningOnly: true }), turn(2, { state: 'text', text: ASSISTANT_NOT_ANSWERED_SENTENCE }, {}), turn(3, { state: 'text', text: 'Another stored sentence.' }, {})],
      earlierTurns: 0,
      previousThreadClearedAt: null,
    } as unknown as AssistantThreadResponse;
    const h = harness(async () => ok(REFUSE), 1000, async () => ok(stored));
    render(h.tree());
    expect(await screen.findByText('Another stored sentence.')).toBeTruthy();
    // the old turn without the mark keeps its sentence; the marked one draws no withheld notice
    expect(screen.getAllByText(ASSISTANT_NOT_ANSWERED_SENTENCE)).toHaveLength(1);
    expect(screen.queryByText(/not shown/)).toBeNull();
    expect(screen.getAllByText(SCREENING_LINE)).toHaveLength(3);
  });

  it('shows the message again for a turn read back from the stored thread', async () => {
    const stored: AssistantThreadResponse = {
      turns: [{ id: '0192f000-0000-7000-8000-000000000001', seq: 1, at: '2026-11-18T10:00:00.000Z', route: 'view', outcome: 'answered', question: 'Did you screen these entities?', citedElements: 0, steps: 0, answer: { screenings: [note(FIRST)], blocks: [{ kind: 'refusal', sentence: { state: 'text', text: 'A stored sentence.' } }] } }],
      earlierTurns: 0,
      previousThreadClearedAt: null,
    } as AssistantThreadResponse;
    const h = harness(async () => ok(REFUSE), 1000, async () => ok(stored));
    render(h.tree());
    expect(await screen.findByText(SCREENING_LINE)).toBeTruthy();
    await act(async () => userEvent.click(screen.getByRole('button', { name: ASSISTANT_COPY.openScreening })));
    expect(h.state.presentation.view.getState().screeningId).toBe(FIRST);
  });
});
