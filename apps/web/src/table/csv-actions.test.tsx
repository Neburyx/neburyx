import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CsvActions, type Blocked, type CopyState, type ExportState } from './csv-actions.js';
import { CSV_WORDS, tooLargeText } from './csv-words.js';

afterEach(cleanup);

function draw(copy: CopyState, exporting: ExportState, blocked: Blocked = { viewer: false, noRows: false, allCollapsed: false, noInvestigation: false }) {
  const calls = { copy: vi.fn(), export: vi.fn(), download: vi.fn(), retry: vi.fn() };
  render(<CsvActions copy={copy} exporting={exporting} blocked={blocked} onCopy={calls.copy} onExport={calls.export} onDownload={calls.download} onRetry={calls.retry} />);
  return calls;
}

const IDLE = { kind: 'idle' } as const;
const text = (selector: string): string[] => [...document.querySelectorAll(selector)].map((element) => element.textContent ?? '');
const reasonOf = (button: HTMLElement): string | undefined => document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent ?? undefined;

describe('the copy and export actions', () => {
  it('offers both actions before anything is done, and each press reaches its handler', () => {
    const calls = draw(IDLE, IDLE);
    fireEvent.click(screen.getByRole('button', { name: 'Copy table as CSV' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    expect([calls.copy.mock.calls.length, calls.export.mock.calls.length]).toEqual([1, 1]);
  });

  it.each([
    [7, 7, 'Copied 7 rows · 4 columns'],
    [5, 7, 'Copied 5 of 7 rows · 4 columns'],
    [1, 1, 'Copied 1 row · 4 columns'],
  ])('says %i of %i copied rows as drawn, in place of the copy action', (rows, of, said) => {
    draw({ kind: 'copied', rows, of, columns: 4 }, IDLE);
    expect(text('.table-csv-action[data-done]')).toEqual([said]);
    expect(screen.queryByRole('button', { name: 'Copy table as CSV' })).toBeNull();
  });

  it('says the copy was refused under the copy action, before the export action', () => {
    draw({ kind: 'refused' }, IDLE);
    const [message] = document.querySelectorAll('.table-csv-message');
    expect(message?.textContent).toBe('Could not copy. Nothing was copied.');
    expect(message === undefined ? 0 : message.compareDocumentPosition(screen.getByRole('button', { name: 'Export table (CSV)' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the export running in place of its action, offering no second press', () => {
    draw(IDLE, { kind: 'exporting', rows: 5 });
    const busy = screen.getByRole('button', { name: 'Exporting 5 rows…' });
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Export table (CSV)' })).toBeNull();
  });

  it('offers the ready file under the export action', () => {
    const calls = draw(IDLE, { kind: 'ready', rows: 5, loaded: 7 });
    expect(text('.table-csv-message p')).toEqual(['Export ready · 5 of 7 loaded rows']);
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(calls.download).toHaveBeenCalledOnce();
  });

  it('says an expired file has expired, with no link', () => {
    draw(IDLE, { kind: 'expired' });
    expect(text('.table-csv-message')).toEqual(['This export has expired. Export again to make a new file.']);
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
  });

  it.each([
    [{ kind: 'listed', listed: 412, what: 'relationships', limit: 300 } as const, 'Too large to export: 412 relationships listed, the limit is 300. Filter the table or hide items, then export again.'],
    [{ kind: 'listed', listed: 124, what: 'aggregated or derived relationships', limit: 100 } as const, 'Too large to export: 124 aggregated or derived relationships listed, the limit is 100. Filter the table or hide items, then export again.'],
    [{ kind: 'computed', columns: ['Neighbors (loaded)', 'Last observed'], needed: 412, aggregated: false, limit: 300 } as const, 'Too large to export: Neighbors (loaded) and Last observed need 412 relationships, and the limit is 300. Turn off those columns or hide items, then export again.'],
    [{ kind: 'computed', columns: ['Neighbors (loaded)'], needed: 412, aggregated: false, limit: 300 } as const, 'Too large to export: Neighbors (loaded) needs 412 relationships, and the limit is 300. Turn off that column or hide items, then export again.'],
    [{ kind: 'computed', columns: ['Last observed'], needed: 124, aggregated: true, limit: 100 } as const, 'Too large to export: Last observed needs 124 aggregated or derived relationships, and the limit is 100. Turn off that column or hide items, then export again.'],
  ])('words a refusal too large as drawn', (cause, said) => {
    draw(IDLE, { kind: 'refused', sentence: tooLargeText(cause) });
    expect(text('.table-csv-message[data-tone="caution"]')).toEqual([said]);
  });

  it('shows a failure with its trace and Try again, and a wait as a countdown that does nothing yet', () => {
    const calls = draw(IDLE, { kind: 'failed', sentence: CSV_WORDS.failed, traceId: 'tr-1', retry: { kind: 'now' } });
    expect(text('.table-csv-message p')).toEqual(['Export failed. No file was made.', 'Trace tr-1']);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(calls.retry).toHaveBeenCalledOnce();
    cleanup();
    const waiting = draw(IDLE, { kind: 'failed', sentence: CSV_WORDS.rateLimited, traceId: 'tr-2', retry: { kind: 'in', seconds: 12 } });
    const later = screen.getByRole('button', { name: 'Try again in 12 s' });
    expect(later.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(later);
    expect(waiting.retry).not.toHaveBeenCalled();
  });

  it('counts the wait the server asks for down once a second, then offers Try again', async () => {
    vi.useFakeTimers();
    const calls = draw(IDLE, { kind: 'failed', sentence: CSV_WORDS.rateLimited, traceId: 'tr-2', retry: { kind: 'in', seconds: 3 } });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByRole('button', { name: 'Try again in 2 s' }).getAttribute('aria-disabled')).toBe('true');
    for (let tick = 0; tick < 2; tick += 1) await act(async () => vi.advanceTimersByTimeAsync(1000));
    const now = screen.getByRole('button', { name: 'Try again' });
    expect(now.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(now);
    expect(calls.retry).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('offers no Try again where trying again cannot help, and no trace where the server was not reached', () => {
    draw(IDLE, { kind: 'failed', sentence: CSV_WORDS.sourceChanged, traceId: 'tr-3', retry: { kind: 'none' } });
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
    cleanup();
    draw(IDLE, { kind: 'failed', sentence: CSV_WORDS.notReached, retry: { kind: 'now' } });
    expect(text('.table-csv-trace')).toEqual([]);
  });

  it('keeps the export in the Tab order for a Viewer, reading why, and leaves the copy usable', () => {
    const calls = draw(IDLE, IDLE, { viewer: true, noRows: false, allCollapsed: false, noInvestigation: false });
    const action = screen.getByRole('button', { name: 'Export table (CSV)' });
    expect(action.getAttribute('aria-disabled')).toBe('true');
    expect(action.hasAttribute('disabled')).toBe(false);
    expect(reasonOf(action)).toBe('A Viewer cannot export.');
    fireEvent.click(action);
    expect(calls.export).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy table as CSV' }));
    expect(calls.copy).toHaveBeenCalledOnce();
  });

  it('keeps the export in the Tab order in oversight, reading why, and leaves the copy usable', () => {
    const calls = draw(IDLE, IDLE, { viewer: false, oversight: true, noRows: false, allCollapsed: false, noInvestigation: false });
    const action = screen.getByRole('button', { name: 'Export table (CSV)' });
    expect(action.getAttribute('aria-disabled')).toBe('true');
    expect(action.hasAttribute('disabled')).toBe(false);
    expect(reasonOf(action)).toContain('Not available in oversight.');
    expect(reasonOf(action)).toContain('You can explore, but cannot save, export or use AI features.');
    fireEvent.click(action);
    expect(calls.export).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy table as CSV' }));
    expect(calls.copy).toHaveBeenCalledOnce();
  });

  it('marks both actions unusable with no listed row, each reading why', () => {
    const calls = draw(IDLE, IDLE, { viewer: false, noRows: true, allCollapsed: false, noInvestigation: false });
    for (const name of ['Copy table as CSV', 'Export table (CSV)']) {
      const action = screen.getByRole('button', { name });
      expect(action.getAttribute('aria-disabled')).toBe('true');
      expect(reasonOf(action)).toBe('No rows are listed.');
      fireEvent.click(action);
    }
    expect([calls.copy.mock.calls.length, calls.export.mock.calls.length]).toEqual([0, 0]);
  });

  it('leaves Copy usable and Export unusable, with no reason, before there is an investigation to export from', () => {
    const calls = draw(IDLE, IDLE, { viewer: false, noRows: false, allCollapsed: false, noInvestigation: true });
    const exporting = screen.getByRole('button', { name: 'Export table (CSV)' });
    expect(exporting.getAttribute('aria-disabled')).toBe('true');
    expect(exporting.getAttribute('aria-describedby')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy table as CSV' }).getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(exporting);
    expect(calls.export.mock.calls.length).toBe(0);
  });

  it('marks both actions unusable with every group collapsed, one reason under Export, one sentence to a line, and both in the Tab order', () => {
    const calls = draw(IDLE, IDLE, { viewer: false, noRows: false, allCollapsed: true, noInvestigation: false });
    const notes = [...document.querySelectorAll('.table-csv-note')];
    expect(notes).toHaveLength(1);
    expect(notes[0]?.querySelectorAll('br')).toHaveLength(1);
    for (const name of ['Copy table as CSV', 'Export table (CSV)']) {
      const action = screen.getByRole('button', { name });
      expect(action.getAttribute('aria-disabled')).toBe('true');
      expect(action.hasAttribute('disabled')).toBe(false);
      expect(reasonOf(action)).toBe('Every group is collapsed.Expand a group to copy or export its rows.');
      fireEvent.click(action);
    }
    expect([calls.copy.mock.calls.length, calls.export.mock.calls.length]).toEqual([0, 0]);
  });

  it('reads the Viewer\'s reason, not the collapsed groups\' one, when a Viewer has every group collapsed', () => {
    draw(IDLE, IDLE, { viewer: true, noRows: false, allCollapsed: true, noInvestigation: false });
    for (const name of ['Copy table as CSV', 'Export table (CSV)']) expect(reasonOf(screen.getByRole('button', { name }))).toBe('A Viewer cannot export.');
  });

  it('reads the Viewer\'s reason on both actions when a Viewer has no listed row', () => {
    draw(IDLE, IDLE, { viewer: true, noRows: true, allCollapsed: false, noInvestigation: false });
    for (const name of ['Copy table as CSV', 'Export table (CSV)']) {
      const action = screen.getByRole('button', { name });
      expect(action.getAttribute('aria-disabled')).toBe('true');
      expect(reasonOf(action)).toBe('A Viewer cannot export.');
    }
  });
});
