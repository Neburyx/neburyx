import { describe, expect, it } from 'vitest';
import { element, keyOf, LIST_ONE, LIST_TWO, match, result } from './screening-fixtures.js';
import { listsLine, screeningViewOf, shortDate, type ScreeningSubject } from './screening-model.js';
import { notComparedPhrase } from './copy.js';

const subjectOf = (item: { readonly key: string }): ScreeningSubject => ({ caption: item.key, typeName: 'Type A', drawn: true });

describe('the sections of a screening result', () => {
  it('puts every element in exactly one section, and says "no match" only of fully screened elements with no match', () => {
    const elements = [
      element('m', { matches: [match('list-one', 'v3', 'e1', 'Same name')], matchedCount: 1 }),
      element('n'),
      element('p', { state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }] }),
      element('s', { state: 'skipped', skipReason: 'masked' }),
      element('r', { state: 'not-reached' }),
    ];
    const view = screeningViewOf(result(elements), subjectOf, false);
    expect(view.matched.map((entry) => entry.element.key)).toEqual([keyOf('m')]);
    expect(view.noMatch).toBe(1);
    expect(view.partly.map((entry) => entry.element.key)).toEqual([keyOf('p')]);
    expect(view.skipped.map((entry) => entry.element.key)).toEqual([keyOf('s')]);
    expect(view.notReached.map((entry) => entry.element.key)).toEqual([keyOf('r')]);
    expect(view.matched.length + view.noMatch + view.partly.length + view.skipped.length + view.notReached.length).toBe(elements.length);
  });

  it('keeps an element whose matches the cap left out as not shown and never as no match', () => {
    const view = screeningViewOf(result([element('c', { matchedCount: 4 })]), subjectOf, false);
    expect(view.noMatch).toBe(0);
    expect(view.notShown.map((entry) => entry.element.key)).toEqual([keyOf('c')]);
  });

  it('says nothing was screened when no list was loaded, or when nothing was compared', () => {
    expect(screeningViewOf(result([element('a', { state: 'skipped', skipReason: 'no-roles' })], { lists: [] }), subjectOf, false).nothingScreened).toBe('no-list');
    expect(screeningViewOf(result([element('a', { state: 'skipped', skipReason: 'no-roles' })]), subjectOf, false).nothingScreened).toBe('all-skipped');
    expect(screeningViewOf(result([element('a')]), subjectOf, false).nothingScreened).toBeUndefined();
  });

  it('notes that masking is on only when it is on and an element is masked now', () => {
    const elements = [element('s', { state: 'skipped', skipReason: 'masked' })];
    expect(screeningViewOf(result(elements), subjectOf, true).maskedNow).toBe(true);
    expect(screeningViewOf(result(elements), subjectOf, false).maskedNow).toBe(false);
    expect(screeningViewOf(result([element('s', { state: 'skipped', skipReason: 'unavailable' })]), subjectOf, true).maskedNow).toBe(false);
  });

  it('holds no figure where the server sends none, still says the run stopped, and never says that nothing was compared', () => {
    const base = result([element('s', { state: 'skipped', skipReason: 'no-roles' })]);
    const view = screeningViewOf({ ...base, coverage: { complete: false } }, subjectOf, false);
    expect([view.counts, view.stopped, view.nothingScreened]).toEqual([undefined, true, undefined]);
    expect(screeningViewOf({ ...base, elements: [], coverage: { complete: true } }, subjectOf, false).nothingScreened).toBeUndefined();
  });

  it('is stopped when the run did not finish', () => {
    const base = result([element('a')]);
    expect(screeningViewOf({ ...base, coverage: { ...base.coverage, complete: false } }, subjectOf, false).stopped).toBe(true);
  });
});

describe('the words around a result', () => {
  it('names the lists by ID and version', () => {
    expect(listsLine([LIST_ONE, LIST_TWO])).toBe('list-one v3 and list-two v14');
    expect(listsLine([LIST_ONE])).toBe('list-one v3');
    expect(listsLine([LIST_ONE, LIST_TWO, { ...LIST_ONE, listId: 'list-three' }])).toBe('list-one v3, list-two v14 and list-three v3');
  });

  it('shows a date as the frame does, and an unreadable one as given', () => {
    expect(shortDate('2026-11-20T09:00:00Z')).toBe('20 Nov 2026');
    expect(shortDate('not a date')).toBe('not a date');
  });

  it('words every not-compared reason, singular and plural', () => {
    expect(notComparedPhrase('masked', 1)).toBe('1 value masked');
    expect(notComparedPhrase('masked', 3)).toBe('3 values masked');
    expect(notComparedPhrase('empty-or-too-long', 1)).toBe('1 value empty or too long');
    expect(notComparedPhrase('past-the-first-ten', 2)).toBe('2 values past the first 10 of their kind');
    expect(notComparedPhrase('no-list-for-kind', 1)).toBe('1 identifier of a kind no list carries');
    expect(notComparedPhrase('names-not-mapped', 1)).toBe('names (none mapped)');
    expect(notComparedPhrase('identifiers-not-mapped', 1)).toBe('identifiers (none mapped)');
  });
});
