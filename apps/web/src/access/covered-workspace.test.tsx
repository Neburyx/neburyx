// @vitest-environment jsdom
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { patternsWorkspace, settle } from '../patterns/patterns-kit.js';
import { elementKey } from '../state/keys.js';
import { packEdge, packNode, packOf } from '../table/table-kit.js';
import { open, tableWorkspace } from '../table/table-workspace-kit.js';
import { me } from '../test-utils.js';
import { typedNode } from '../workspace/filters-kit.js';
import { heldRecord, TAGS, under } from './held-kit.js';

const UNAVAILABLE = 'The source did not answer. Try again shortly.';
const TITLE = 'Northwind referral review';
const SOURCE = { sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true };
const signedIn = () => me({ identityMode: 'user_based', sources: [under(SOURCE, TAGS)] });
const described = { title: TITLE, caseRef: 'CASE-7', status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' }, sourceState: 'available', startingEntity: null } as const;

const present = (words: readonly string[]): readonly string[] => words.filter((word) => document.body.innerHTML.includes(word));
const unavailable = (): number => screen.queryAllByText(UNAVAILABLE).length;

describe('the workspace while its source has no tag', () => {
  it('holds nothing of the source in the document with a row inspected and the table open, and is as it was once the tag is back', async () => {
    const pack = packOf('banking-fraud');
    const a = packNode('marker-one', pack.types[0].type);
    const b = packNode('marker-two', pack.types[1].type);
    const kit = await tableWorkspace(pack, [a, b], [packEdge('r1', a, b)]);
    act(() => kit.state.describeInvestigation(described));
    const record = heldRecord(kit.state, {});
    await record.readAgain();
    open();
    act(() => kit.state.presentation.select([elementKey(a.ref)]));
    await settle();
    const ofTheSource = [TITLE, 'marker-one', 'marker-two'];
    expect(present(ofTheSource)).toEqual(ofTheSource);
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeTruthy();

    await record.change(undefined);
    await settle();
    expect(present(ofTheSource)).toEqual([]);
    expect(unavailable()).toBe(1);
    expect(screen.queryByRole('region', { name: 'Table' })).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(screen.getByText('CASE-7')).toBeTruthy();

    await record.change(TAGS);
    await settle();
    expect(unavailable()).toBe(0);
    expect(present(ofTheSource)).toEqual(ofTheSource);
    expect(screen.getByRole('region', { name: 'Table' })).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeTruthy();
    expect([...kit.state.presentation.view.getState().selection]).toEqual([elementKey(a.ref)]);
  });

  async function searching() {
    const kit = await patternsWorkspace({ me: signedIn(), nodes: [typedNode('acc-1', 'kind-a')], opened: null });
    act(() => kit.state.describeInvestigation(described));
    const record = heldRecord(kit.state, {});
    await record.readAgain();
    await settle();
    return { ...kit, record };
  }

  it('keeps what was typed into a panel, in the same field, and draws it again with the tag', async () => {
    const kit = await searching();
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const typed = screen.getByRole<HTMLInputElement>('searchbox');
    await userEvent.type(typed, 'typed words');
    await kit.record.change(undefined);
    await settle();
    expect(screen.queryByRole('searchbox')).toBeNull();
    await kit.record.change(TAGS);
    await settle();
    expect(screen.getByRole('searchbox')).toBe(typed);
    expect(typed.value).toBe('typed words');
  });

  it('covers while the record cannot be read, and reads it again on Retry', async () => {
    const kit = await searching();
    kit.record.fail();
    await kit.record.readAgain();
    expect(present([TITLE])).toEqual([]);
    expect(unavailable()).toBe(1);
    kit.record.restore();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(unavailable()).toBe(0);
    expect(present([TITLE])).toEqual([TITLE]);
  });

  it.each(['unreachable', 'repeated-timeouts'] as const)('draws and announces no banner that says the graph is still there, and draws it again with the tag (%s)', async (reason) => {
    const kit = await searching();
    act(() => void kit.banner.showFailure({ code: 'SOURCE_UNAVAILABLE', message: UNAVAILABLE, retryable: true, traceId: 'tr-1', details: { reason } }, { source: 'Demo source', resend: () => undefined }));
    const claim = 'The loaded graph remains available';
    const shown = () => screen.queryByRole('region', { name: 'Request status' })?.textContent ?? '';
    expect(shown()).toContain(claim);

    await kit.record.change(undefined);
    await settle();
    expect(screen.queryByRole('region', { name: 'Request status' })).toBeNull();
    expect(present([claim])).toEqual([]);

    await kit.record.change(TAGS);
    await settle();
    expect(shown()).toContain(claim);
  });

  it('runs no key that acts on what is covered', async () => {
    const kit = await searching();
    act(() => kit.state.presentation.select([elementKey(typedNode('acc-1', 'kind-a').ref)]));
    await kit.record.change(undefined);
    await settle();
    await userEvent.keyboard('{Delete}');
    expect(kit.state.presentation.view.getState().hidden.size).toBe(0);
  });
});
