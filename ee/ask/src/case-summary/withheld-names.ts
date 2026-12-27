/**
 * The names of what is hidden from a person, in a text the operator wrote. A text that uses one is not sent to the model for that person, in whole. Nothing else is searched: what the person wrote, what they see and
 * what the model drafts stay as they are, so that no answer differs between a hidden name and one nothing declares.
 */

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** The plurals English does not make with an ending; a name that is one of either column is looked for as both. */
const IRREGULAR: readonly (readonly [string, string])[] = [
  ['person', 'people'],
  ['child', 'children'],
  ['man', 'men'],
  ['woman', 'women'],
  ['criterion', 'criteria'],
  ['index', 'indices'],
];

function formsOf(word: string): string {
  const stem = word.endsWith('ies') ? `${word.slice(0, -3)}y` : word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
  const others = [
    ...IRREGULAR.filter((pair) => pair.includes(word) || pair.includes(stem)).flat(),
    ...(stem.endsWith('y') ? [`${stem.slice(0, -1)}ies`] : []),
    ...(word.endsWith('sis') ? [`${word.slice(0, -2)}es`] : []),
    // the name may be the plural itself (`Boxes`, `Analyses`, `Movies`)
    ...(/(?:s|x|z|ch|sh|o)es$/u.test(word) ? [word.slice(0, -2)] : []),
    ...(word.endsWith('ses') ? [`${word.slice(0, -2)}is`] : []),
    ...(word.endsWith('ies') ? [word.slice(0, -1)] : []),
  ];
  // a word that ends in `s` may be a singular of its own (`status`), so it takes `es` too
  return `(?:${[`${escaped(stem)}(?:s|es)?`, `${escaped(word)}(?:es)?`, ...others.map(escaped)].join('|')})`;
}

/** The name as a whole word or phrase, in any case: its words may be joined as the name writes them or apart (`BankAccount`, `bank account`, `KEPT_IN`, `kept in`). */
function patternOf(name: string): RegExp | undefined {
  const words = name.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})|[\s_-]+/u).filter((word) => word !== '').map((word) => word.toLowerCase());
  const last = words.pop();
  return last === undefined ? undefined : new RegExp(`(?<![\\p{L}\\p{N}])${[...words.map(escaped), formsOf(last)].join('[\\s_-]*')}(?![\\p{L}\\p{N}])`, 'iu');
}

export function holdsName(text: string, names: readonly string[] | undefined): boolean {
  return names !== undefined && names.some((name) => patternOf(name)?.test(text) === true);
}

/** `holdsName`, also where a name is one word among those a camel-case name of the text is made of. */
export function namesHidden(text: string, names: readonly string[] | undefined): boolean {
  return holdsName(text, names) || holdsName(text.replace(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/gu, ' '), names);
}
