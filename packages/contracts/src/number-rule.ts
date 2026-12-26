import type { EdgeRef, ElementRef } from './graph.js';

/** Words of a number or a date, which get their own reason; the list holds none of them, so the rule would refuse them anyway. */
export const NUMBER_OR_DATE_WORDS: ReadonlySet<string> = new Set(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion dozen hundreds thousands millions billions dozens first second third fourth fifth sixth seventh eighth ninth tenth january february march april june july august september october november december monday tuesday wednesday thursday friday saturday sunday'.split(
    ' ',
  ),
);

/** Whether a text states a number or a date: a figure, or a word of one. */
export const holdsNumber = (text: string): boolean => /\p{N}/u.test(text) || (text.match(/\p{L}+/gu) ?? []).some((word) => NUMBER_OR_DATE_WORDS.has(word.toLowerCase()));

/** The identifiers of the cited elements, and `titles` of theirs, that hold both a letter and a digit: names of elements that were read again, so that the digits in them state no number. */
const citedNames = (cites: readonly (ElementRef | EdgeRef)[], titles: readonly string[]): string[] =>
  cites
    .flatMap((ref) => {
      if ('stableId' in ref) return [ref.stableId];
      const { from, to } = 'derived' in ref ? ref.derived : ref.aggregate;
      return [from.stableId, to.stableId];
    })
    .concat(titles)
    .filter((name) => /\p{L}/u.test(name) && /\p{N}/u.test(name))
    .sort((a, b) => b.length - a.length);

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Whether a text states a number besides the digits of the identifiers, and of the `titles` given, of the elements it cites. */
export const statesNumber = (words: string, cites: readonly (ElementRef | EdgeRef)[], titles: readonly string[] = []): boolean =>
  holdsNumber(citedNames(cites, titles).reduce((rest, name) => rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped(name)}(?![\\p{L}\\p{N}])`, 'gu'), ' '), words));
