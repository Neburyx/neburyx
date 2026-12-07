import { describe, expect, it } from 'vitest';
import { edge, node } from '../state/test-data.js';
import { citedElementsText, leadCardsOf, leadCountText, markerGroupsOf, markerText, type Citation } from './lead-model.js';
import { displayOf, entityKey, leadOf, noDisplay, relationshipKey, SOURCE } from './leads-test-kit.js';

const keys = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, index) => entityKey(`e-${from + index}`));
const citations = (numbers: readonly number[], unavailable: readonly number[] = []): Citation[] =>
  numbers.map((number) => ({ number, reference: entityKey(`e-${number}`), available: !unavailable.includes(number) }));

describe('the numbers of the citations', () => {
  it('numbers the references across the leads in rank order, whatever order the leads come in, and gives an element cited twice a number in each', () => {
    const shared = entityKey('e-1');
    const cards = leadCardsOf([leadOf(2, [shared, entityKey('e-30')]), leadOf(1, keys(1, 20))], displayOf([]));
    expect(cards.map((card) => card.rank)).toEqual([1, 2]);
    expect(cards[0]?.citations.map((citation) => citation.number)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(cards[1]?.citations).toEqual([
      { number: 21, reference: shared, available: false },
      { number: 22, reference: entityKey('e-30'), available: false },
    ]);
  });

  it('writes three or more consecutive numbers as a range, and fewer each alone', () => {
    expect(markerGroupsOf(citations([1, 2])).map(markerText)).toEqual(['[1]', '[2]']);
    expect(markerGroupsOf(citations([21, 22, 23])).map(markerText)).toEqual(['[21–23]']);
    expect(markerGroupsOf(citations([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])).map(markerText)).toEqual(['[3–20]']);
  });

  it('breaks a range where an element cannot be shown, so that an unavailable number is never pressable as part of a range', () => {
    const groups = markerGroupsOf(citations([1, 2, 3, 4, 5, 6, 7], [4]));
    expect(groups.map((group) => [markerText(group), group.available])).toEqual([
      ['[1–3]', true],
      ['[4]', false],
      ['[5–7]', true],
    ]);
  });
});

describe('the count lines of a lead', () => {
  it('shows the lead’s own count as exact only where the route says so and it covers what the lead lists', () => {
    expect(leadCountText({ quality: 'exact', value: 20 }, 20)).toBe('20 · exact');
    expect(leadCountText({ quality: 'exact', value: 12 }, 20)).toBe('≥ 20 · lower bound');
    expect(leadCountText({ quality: 'unknown' }, 20)).toBe('no count');
  });

  it('never shows two numbers on one lead that contradict each other', () => {
    const contradicts = (own: string, listed: number): boolean => {
      const value = /(\d[\d,]*)/.exec(own)?.[1];
      return value !== undefined && Number(value.replace(/,/g, '')) < listed;
    };
    for (const quality of ['exact', 'estimated', 'lowerBound'] as const)
      for (const value of [0, 1, 5, 19, 20, 21, 40])
        for (const listed of [1, 5, 20]) expect(contradicts(leadCountText({ quality, value }, listed), listed), `${quality} ${value} of ${listed}`).toBe(false);
  });

  it('writes the lead’s own count in the frame’s forms', () => {
    expect(leadCountText({ quality: 'lowerBound', value: 6 }, 3)).toBe('≥ 6 · lower bound');
    expect(leadCountText({ quality: 'estimated', value: 38 }, 20)).toBe('~38 (estimated)');
    expect(leadCountText({ quality: 'estimated', value: 12 }, 20)).toBe('≥ 20 · lower bound');
  });

  it('counts only the references the lead lists, and says how many of them cannot be shown', () => {
    expect(citedElementsText(20, 0)).toBe('20 cited elements · exact');
    expect(citedElementsText(1, 0)).toBe('1 cited element · exact');
    expect(citedElementsText(3, 1)).toBe('3 cited elements · exact · 1 not available');
    expect(citedElementsText(3, 3)).toBe('3 cited elements · exact · none available');
    const [card] = leadCardsOf([leadOf(1, keys(1, 3), { count: { quality: 'lowerBound', value: 9 } })], displayOf(['e-1', 'e-2']));
    expect([card?.listed, card?.unavailable, card?.ownCount]).toEqual([3, 1, '≥ 9 · lower bound']);
  });
});

describe('the reason of a lead', () => {
  it('shows the route’s sentence as it returned it, with no title put into it, and the pattern label only where the route gave one', () => {
    const text = 'A cycle runs through these elements: at least 3 elements. Not everything was read, so there may be more.';
    const [labelled, plain] = leadCardsOf([leadOf(1, keys(1, 3), { reason: 'cycle', text, label: 'A pattern name', partial: true }), leadOf(2, keys(4, 5))], displayOf(['e-1']));
    expect(labelled?.reason).toEqual({ text, label: 'A pattern name', partial: true });
    expect(plain?.reason).toEqual({ text: 'These elements share a connection: at least 2 elements.', partial: false });
  });

  it('sets the partial flag only from the lead’s own flag, never from its sentence or its not-done codes', () => {
    const [card] = leadCardsOf([leadOf(1, keys(1, 2), { text: 'These elements were only partly read: at least 2 elements.', reason: 'partly-read', notDone: ['budget'] })], noDisplay);
    expect(card?.reason.partial).toBe(false);
  });
});

describe('the heading of a lead', () => {
  it('takes the subject’s title from the display read, a masked title as its mask, and its type as the profile names it', () => {
    const [card] = leadCardsOf([leadOf(1, keys(1, 2))], displayOf(['e-1'], { 'e-1': { title: 'J••• L•••', masked: true } }), (entityType) => (entityType === 'type-a' ? 'Type A' : undefined));
    expect(card?.heading).toEqual({ available: true, title: 'J••• L•••', type: 'Type A', masked: true });
  });

  it('leaves the type off where the profile is not read, and never shows the type the read returned in its place', () => {
    const [card] = leadCardsOf([leadOf(1, keys(1, 2))], displayOf(['e-1']));
    expect(card?.heading).toEqual({ available: true, title: 'e-1', masked: false });
    expect(JSON.stringify(card?.heading)).not.toContain('type-a');
  });

  it('shows a subject the read did not return as not available, with no title from anywhere else', () => {
    const [card] = leadCardsOf([leadOf(1, keys(1, 2))], displayOf(['e-2']));
    expect(card?.heading).toEqual({ available: false });
  });

  it('keeps the display name of a missing subject’s type from the profile, and only that', () => {
    const [card] = leadCardsOf([leadOf(1, keys(1, 2))], displayOf(['e-2']), (entityType) => (entityType === 'type-a' ? 'Type A' : undefined));
    expect(card?.heading).toEqual({ available: false, type: 'Type A' });
  });

  it('titles a relationship subject by its ends as read now', () => {
    const subject = relationshipKey('r-1', 'e-1', 'e-2');
    const display = new Map([[subject, { kind: 'edge' as const, edge: edge(SOURCE, 'r-1', 'e-1', 'e-2'), from: node(SOURCE, 'e-1') }]]);
    const [card] = leadCardsOf([leadOf(1, [subject])], display);
    expect(card?.heading).toEqual({ available: true, title: 'e-1 → e-2', type: 'rel-a', masked: false });
  });
});

describe('the model as a whole', () => {
  const GUILT_OR_INTENT = ['suspicious', 'suspect', 'fraud', 'guilty', 'criminal', 'launder', 'illegal', 'intent', 'scheme', 'clean', 'innocent', 'cleared'];

  it('gives the same cards for the same result and display read', () => {
    const leads = [leadOf(1, keys(1, 4)), leadOf(2, keys(3, 6), { count: { quality: 'unknown' } })];
    const display = displayOf(['e-1', 'e-3', 'e-5']);
    expect(leadCardsOf(leads, display)).toEqual(leadCardsOf(leads, display));
  });

  it('writes no guilt or intent word in any line it makes', () => {
    const lines = [
      citedElementsText(3, 0),
      citedElementsText(3, 1),
      citedElementsText(3, 3),
      leadCountText({ quality: 'unknown' }, 1),
      leadCountText({ quality: 'estimated', value: 9 }, 1),
      leadCountText({ quality: 'lowerBound', value: 2 }, 1),
    ];
    for (const line of lines) for (const word of GUILT_OR_INTENT) expect(line.toLowerCase()).not.toContain(word);
  });
});
