import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The table checks read every name from the served profile, as the product does: no spec of theirs writes a pack's entity type, label, relationship type, rule or property key
 * as a string literal. The repo's own domain check does not scan `tools/ux`, so this one scans these files, for the words of both packs.
 */
const CHECKED = [
  'tests/table-readouts.spec.ts',
  'tests/table-states.spec.ts',
  'tests/table-one-set.spec.ts',
  'tests/table-combinations.spec.ts',
  'tests/table-mask.spec.ts',
  'tests/table-requests.spec.ts',
  'tests/table-export-agreement.spec.ts',
  'tests/table-keyboard.spec.ts',
  'tests/support/table-sets.ts',
  'tests/support/states.ts',
  'tests/support/fixture-shape.ts',
  'tests/support/requests.ts',
  'tests/support/one-set-causes.ts',
];

interface Profile {
  readonly entityTypes: readonly { readonly type: string; readonly label?: string; readonly displayName?: string; readonly properties: readonly string[] }[];
  readonly relationshipTypes: readonly { readonly type: string; readonly properties: readonly string[] }[];
  readonly derivedRules: readonly { readonly id: string }[];
}

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function wordsOf(profile: Profile): ReadonlySet<string> {
  return new Set([
    ...profile.entityTypes.flatMap((entry) => [entry.type, entry.label, entry.displayName, ...entry.properties]),
    ...profile.relationshipTypes.flatMap((row) => [row.type, ...row.properties]),
    ...profile.derivedRules.map((rule) => rule.id),
  ].filter((word): word is string => word !== undefined && word !== ''));
}

const WORDS: ReadonlySet<string> = new Set([...wordsOf(JSON.parse(read('fixtures/profile.json')) as Profile), ...wordsOf(JSON.parse(read('fixtures/profile-insurance.json')) as Profile)]);

/** Each string literal of a file that is a pack word, with its line: quoted with ', " or `, whole, as the repo's domain check reads a literal. */
function packWordsIn(text: string, words: ReadonlySet<string> = WORDS): readonly string[] {
  return text.split('\n').flatMap((line, at) => [...line.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].flatMap((match) => (words.has(match[2] ?? '') ? [`line ${at + 1}: ${match[2] ?? ''}`] : [])));
}

describe('the words of the packs in the table checks', () => {
  it('are written in none of their files', () => {
    const found = CHECKED.filter((path) => existsSync(new URL(`../${path}`, import.meta.url))).flatMap((path) => packWordsIn(read(path)).map((where) => `${path} ${where}`));
    expect(found).toEqual([]);
  });

  it('(canary) are found when a file writes one', () => {
    const [word = ''] = [...WORDS];
    expect(packWordsIn(`const type = '${word}';\nconst other = "not one of them";`)).toEqual([`line 1: ${word}`]);
  });
});
