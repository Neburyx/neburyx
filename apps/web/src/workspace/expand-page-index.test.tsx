import { cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { answerExpand, answerPreview, inPanel, panelRig, response } from './supernode-kit.js';

afterEach(() => cleanup());

const count = { quality: 'unknown' as const, scope: 'x' };
const page = (neighborType: string, over: Record<string, unknown>) => ({ neighborType, returned: 1, hasMore: true, matchingTotal: count, ...over });

async function shown(pages: ReturnType<typeof page>[]) {
  const rig = panelRig();
  await rig.open();
  await answerPreview(rig.previews[0]);
  await userEvent.setup().click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
  await answerExpand(rig.expansions[0], response({ pages: pages as never }));
  return rig;
}

const lineOf = () => inPanel().getByText('Next page withheld').closest('div')?.querySelector('.supernode-withheld-count')?.textContent;

describe('the count line of a type whose next page was withheld', () => {
  it('starts with the page the API numbered, then goes on as before', async () => {
    await shown([page('kind-b', { nextPageWithheld: true, pageIndex: 3 })]);
    expect(lineOf()).toBe('Page 3 · kind-b · 1 shown · 14 not retrieved');
  });

  it('is exactly as before when the answer has no page index', async () => {
    await shown([page('kind-b', { nextPageWithheld: true })]);
    expect(lineOf()).toBe('kind-b · 1 shown · 14 not retrieved');
  });

  it('never says "of" a number of pages', async () => {
    await shown([page('kind-b', { nextPageWithheld: true, pageIndex: 2 })]);
    expect(lineOf()).not.toMatch(/\bof\b/);
  });

  it('gives each withheld type its own page number, and none to a type that is not withheld', async () => {
    await shown([page('kind-b', { nextPageWithheld: true, pageIndex: 2 }), page('type-c', { nextCursor: 'v1.c.m', pageIndex: 4 })]);
    const notes = [...document.querySelectorAll('.supernode-withheld-count')].map((note) => note.textContent);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^Page 2 · kind-b/);
    expect(document.body.textContent).not.toContain('Page 4');
  });
});
