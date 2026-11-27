import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CsvActions, type CopyState, type ExportState } from './csv-actions.js';
import { tooLargeText } from './csv-words.js';

afterEach(cleanup);

function draw(copy: CopyState, exporting: ExportState, viewer = false) {
  const calls = { copy: vi.fn(), export: vi.fn(), download: vi.fn(), retry: vi.fn() };
  render(<CsvActions copy={copy} exporting={exporting} viewer={viewer} onCopy={calls.copy} onExport={calls.export} onDownload={calls.download} onRetry={calls.retry} />);
  return calls;
}

const IDLE = { kind: 'idle' } as const;

describe('the copy and export actions', () => {
  it('offers both actions before anything is done, and each press reaches its handler', () => {
    const calls = draw(IDLE, IDLE);
    fireEvent.click(screen.getByRole('button', { name: 'Copy table as CSV' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    expect([calls.copy.mock.calls.length, calls.export.mock.calls.length]).toEqual([1, 1]);
  });

  it('says what was copied in place of the copy action', () => {
    draw({ kind: 'copied', rows: 7, columns: 4 }, IDLE);
    expect(screen.getByRole('status').textContent).toBe('Copied 7 rows · 4 columns');
    expect(screen.queryByRole('button', { name: 'Copy table as CSV' })).toBeNull();
  });

  it('says the copy was refused under the copy action, before the export action', () => {
    draw({ kind: 'refused' }, IDLE);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Could not copy. Nothing was copied.');
    expect(alert.compareDocumentPosition(screen.getByRole('button', { name: 'Export table (CSV)' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the export running in place of its action, offering no second press', () => {
    draw(IDLE, { kind: 'exporting', rows: 7 });
    expect(screen.getByRole('status').textContent).toBe('Exporting 7 rows…');
    expect(screen.queryByRole('button', { name: 'Export table (CSV)' })).toBeNull();
  });

  it('offers the ready file under the export action', () => {
    const calls = draw(IDLE, { kind: 'ready', rows: 7, loaded: 9 });
    expect(screen.getByText('Export ready · 7 of 9 loaded rows')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(calls.download).toHaveBeenCalledOnce();
  });

  it('says why an export too large was refused, naming the listed rows and the limit', () => {
    draw(IDLE, { kind: 'refused', sentence: tooLargeText({ kind: 'listed', listed: 412, what: 'relationships', limit: 300 }) });
    expect(screen.getByRole('alert').textContent).toBe('Too large to export: 412 relationships listed, the limit is 300. Filter the table or hide items, then export again.');
  });

  it('says the export failed and offers Try again', () => {
    const calls = draw(IDLE, { kind: 'failed' });
    expect(screen.getByRole('alert').querySelector('p')?.textContent).toBe('Export failed. No file was made.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(calls.retry).toHaveBeenCalledOnce();
  });

  it('disables the export for a Viewer and says why, leaving the copy enabled', () => {
    const calls = draw(IDLE, IDLE, true);
    const action = screen.getByRole('button', { name: 'Export table (CSV)' });
    expect(action).toHaveProperty('disabled', true);
    expect(document.getElementById(action.getAttribute('aria-describedby') ?? '')?.textContent).toBe('A Viewer cannot export.');
    fireEvent.click(screen.getByRole('button', { name: 'Copy table as CSV' }));
    expect(calls.copy).toHaveBeenCalledOnce();
  });
});
