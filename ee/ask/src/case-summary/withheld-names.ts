import { SENSITIVE_TITLE_KEY, type TypeDescriptions } from '@neburyx/contracts';
import type { AssembledText } from './assemble.js';

/**
 * The names of hidden types in text made for a person. A model's draft may not use one, so that its wording cannot reveal a type the person may not see. A name the person wrote, or one they can see, is no reason to remove
 * anything: removal is then the same for a hidden type and for a name nothing declares, and confirms neither.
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

/** The text without its passages that name a hidden type: a heading, a list item with the lines that continue it, or a paragraph, each left out whole. */
export function withoutPassagesNaming(text: string, names: readonly string[] | undefined): string {
  if (names === undefined || names.length === 0) return text;
  const passages: string[][] = [];
  for (const line of text.split('\n')) {
    const open = passages.at(-1);
    const first = open?.[0] ?? '';
    if (open !== undefined && first.trim() !== '' && !first.startsWith('#') && line.trim() !== '' && !/^(?:#|- )/u.test(line)) open.push(line);
    else passages.push([line]);
  }
  return passages
    .filter((passage) => !holdsName(passage.join(' '), names))
    .flat()
    .join('\n');
}

/**
 * The names a type catalog shows the person: the display name of each entity type, each relationship type, which is shown under its own name, and the label and unit of every property of either. The catalog is made from
 * the person's own view of the source, so it holds no name, label or unit of a hidden type.
 */
function catalogNamesOf(catalog: TypeDescriptions | undefined): readonly string[] {
  if (catalog === undefined) return [];
  const names = [...catalog.entityTypes.map((entry) => entry.displayName), ...catalog.relationshipTypes.map((entry) => entry.type)];
  const properties = [...catalog.entityTypes, ...catalog.relationshipTypes].flatMap((entry) => Object.values(entry.propertyDisplay ?? {}));
  return [...names, ...properties.flatMap((property) => [property.label, property.unit]).filter((text) => text !== undefined)];
}

/**
 * What the person can see of the source: of the data sent, the ids, titles and types of the elements, the names and values of their properties and the ends and the rule of a relationship; and the names of
 * `catalogNamesOf`, whether an element of the type is sent or not. The words the product writes around them (a line's own words, the name of an analysis score, a read's label, a coverage line, a finding, a typology
 * line) are no reason to keep a name.
 */
export function dataOf({ keys, sentValues, scored, dataNames }: Pick<AssembledText, 'keys' | 'sentValues' | 'scored' | 'dataNames'>, catalog?: TypeDescriptions): readonly string[] {
  const elements = [...keys].flatMap(([key, target]) => {
    const sent = (sentValues?.get(key) ?? []).filter((value) => scored?.has(`${key}\u0000${value.key}`) !== true);
    return [...(target.kind === 'entity' ? [target.ref.stableId] : []), ...(target.title === undefined ? [] : [target.title]), ...sent.flatMap((value) => (value.key === SENSITIVE_TITLE_KEY ? [value.text] : [value.key, value.text]))];
  });
  return [...elements, ...(dataNames ?? []), ...catalogNamesOf(catalog)];
}

/** The names of the hidden types a draft may not use: those in none of the texts, which are what the person wrote and the data they see. Undefined when there is none. */
export function withheldNamesOf(hidden: readonly string[] | undefined, given: readonly string[]): readonly string[] | undefined {
  const names = hidden?.filter((name) => !given.some((text) => holdsName(text, [name])));
  return names === undefined || names.length === 0 ? undefined : names;
}
