import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { within } from '@testing-library/react';
import { answerExpand, answerPreview, inPanel, panelRig, previewOf, relation, response } from './supernode-kit.js';
import { ref } from '../state/test-data.js';

afterEach(() => cleanup());

const withheld = () => response({ pages: [{ neighborType: 'kind-b', returned: 1, hasMore: true, nextPageWithheld: true, matchingTotal: { quality: 'unknown', scope: 'x' } }] });

async function loaded() {
  const rig = panelRig();
  await rig.open();
  await answerPreview(rig.previews[0]);
  await userEvent.setup().click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
  await answerExpand(rig.expansions[0], withheld());
  return rig;
}

describe('the expansion form for a type whose next page was withheld', () => {
  it('says "Next page withheld" with its sentence and the narrowing hint, since the form offers narrowing', async () => {
    await loaded();
    const note = inPanel().getByText('Next page withheld').closest('div');
    expect(note?.textContent).toContain('The next page would go over the size limit of this read, so it was not returned. Nothing from it is shown.');
    expect(note?.textContent).toContain('Narrow the expansion by relationship type or by entity type to read fewer at a time.');
  });

  it('asks nothing for the withheld type when the same load is asked again, and still asks the others', async () => {
    const { expansions } = await loaded();
    await userEvent.setup().click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    expect(expansions).toHaveLength(2);
    expect(expansions[1]?.body.neighborTypes).not.toContain('kind-b');
    expect(expansions[1]?.body.cursors).toBeUndefined();
  });

  it('sends nothing at all when the withheld type is the only one ticked', async () => {
    const { expansions } = await loaded();
    const user = userEvent.setup();
    for (const name of ['type-c', 'type-d']) await user.click(inPanel().getByRole('checkbox', { name: new RegExp(name) }));
    await user.click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    expect(expansions).toHaveLength(1);
  });

  it('starts a new first read, with no cursor, once the relationship type is narrowed', async () => {
    const { expansions } = await loaded();
    const user = userEvent.setup();
    await user.selectOptions(inPanel().getByRole('combobox', { name: 'Relationship type' }), 'link-a');
    await user.click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    expect(expansions).toHaveLength(2);
    expect(expansions[1]?.body.cursors).toBeUndefined();
  });

  it('shows no notice for a page that is not withheld', async () => {
    const rig = panelRig();
    await rig.open();
    await answerPreview(rig.previews[0]);
    await userEvent.setup().click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    await answerExpand(rig.expansions[0], response());
    expect(screen.queryByText('Next page withheld')).toBeNull();
  });

  it('says so on the node card too, and the card asks for nothing for that type, narrowed or not', async () => {
    const rig = await loaded();
    const card = within(inPanel().getByRole('region', { name: 'Node' }));
    expect(card.getByText('The next page would go over the size limit of this read, so it was not returned. Nothing from it is shown.')).toBeTruthy();
    expect(card.queryByRole('button', { name: /: kind-b$/ })).toBeNull();
    expect(rig.expansions).toHaveLength(1);
  });

  it('keeps the count line and its label on the card next to the notice, and the card (which offers no narrowing) gives no narrowing hint', async () => {
    await loaded();
    const card = within(inPanel().getByRole('region', { name: 'Node' }));
    expect(card.getAllByText(/1 loaded · .*not loaded/).length).toBeGreaterThan(0);
    expect(card.queryByText(/Narrow the expansion/)).toBeNull();
  });
});

describe('the notice of a type whose next page was withheld', () => {
  it('draws "Next page withheld" as a chip, then the sentence, and a count line made only from counts the form carries, with their labels', async () => {
    await loaded();
    const note = inPanel().getByText('Next page withheld').closest('div');
    expect(inPanel().getByText('Next page withheld').classList.contains('supernode-withheld-chip')).toBe(true);
    expect(note?.textContent).toContain('kind-b · 1 shown · 14 not retrieved');
  });

  it('says there is no count when the preview has none, and makes none', async () => {
    const rig = panelRig();
    await rig.open();
    await answerPreview(rig.previews[0], previewOf({ byNeighborType: [{ entityType: 'kind-b', count: { quality: 'unknown', scope: 'x' } }] }));
    await userEvent.setup().click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    await answerExpand(rig.expansions[0], withheld());
    expect(inPanel().getByText('Next page withheld').closest('div')?.textContent).toContain('1 shown · not retrieved: no count');
  });

  it('counts the members of an aggregate relationship as the node card does, not one for the edge', async () => {
    const rig = panelRig();
    await rig.open();
    await answerPreview(rig.previews[0]);
    await userEvent.setup().click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    const edge = { ...relation('g1', 'n1', 'b1'), ref: { sourceId: 'a', aggregate: { type: 'link-a', from: ref('a', 'type-a', 'n1'), to: ref('a', 'kind-b', 'b1') } }, memberCount: { value: 10, quality: 'exact' as const, scope: 'x' } };
    await answerExpand(rig.expansions[0], { ...withheld(), edges: [edge] });
    expect(inPanel().getByText('Next page withheld').closest('div')?.textContent).toContain('kind-b · 10 shown · 5 not retrieved');
  });
});
