import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderExport, shownState } from '../exports/harness.js';
import { CLEARED_LINE } from './copy.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

vi.mock('../exports/picture.js', async (original) => ({ ...(await original<typeof import('../exports/picture.js')>()), composePicture: async () => new Blob(['final'], { type: 'image/png' }) }));

afterEach(cleanup);

const settle = async (): Promise<void> => act(async () => undefined);
const SOURCE_LINE = 'The source of this export changed since it was made. The file is no longer available.';

describe('the card of a pack the export dialog made, after the source’s tags change', () => {
  it.each([
    ['another allowance', OTHER_ALLOWANCE, CLEARED_LINE],
    ['another identity', OTHER_IDENTITY, SOURCE_LINE],
  ])('is dropped under %s, with the line of that change, and no other pack is made', async (_name, tags, line) => {
    const state = shownState('open');
    const record = heldRecord(state, { sourceId: 'demo' });
    await settle();
    const create = vi.fn(async () => ({ ok: true as const, value: under({ packId: 'pack-1', sha256: 'a'.repeat(64), sizeBytes: 1200, createdAtUtc: '2026-12-11T10:15:00.000Z' }, TAGS) }));
    const download = vi.fn();
    renderExport(state, { evidencePackStatus: async () => ({ ok: true, value: { available: true } }), createEvidencePack: create, downloadEvidencePack: download }, () => Promise.resolve(new Blob(['drawing'], { type: 'image/png' })), record.shell);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    const box = within(screen.getByRole('dialog'));
    await userEvent.click(box.getByRole('radio', { name: 'Evidence pack' }));
    await userEvent.click(box.getByRole('button', { name: 'Create evidence pack' }));
    await settle();
    expect(box.getByText('Evidence pack created.')).toBeTruthy();
    await record.change(tags);
    expect(box.queryByText('Evidence pack created.')).toBeNull();
    expect(box.queryByRole('link', { name: 'Open in Evidence packs' })).toBeNull();
    expect(box.queryByRole('button', { name: 'Download pack' })).toBeNull();
    expect(box.getByText(line)).toBeTruthy();
    // nor does the card come back with the tags it was made under
    await record.change(TAGS);
    expect(box.queryByText('Evidence pack created.')).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();
  });
});
