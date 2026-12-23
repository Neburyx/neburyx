import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAPPING_READER_REGISTER, type ReaderProof, type ReaderRow } from '../testing/mapping-reader-register.js';

const root = new URL('../../../../', import.meta.url);
const textOf = (file: string): string => readFileSync(new URL(file, root), 'utf8');

/** A file of the API reads the mapping when it names one of its models, its sources or a part of one, a view of a source, or a stored check report. */
const API_READER = /\b(MappingModel|SourceModel|EntityModel|RelationshipModel|SourceView)\b|mapping\??\.sources\b|\bview\.source\b|\b(source|model)\??\.(entities|relationships|derived|presets|builtInDefinitions|patternOrder|styleRules)\b|\blatestChecksFor\b|\bsource_checks\b/;
const API_READ = /(\bmapping|\bsources)\??\.(sources|find|map|flatMap|filter|some|forEach|every)\b|\bsources\[|\bview\.source\b|\.(entities|relationships|derived|presets|builtInDefinitions|patternOrder|styleRules)\b|\blatestChecksFor\(|\bsource_checks\b/g;
/** A file of `ee/` reads it through what a request is handed, the only way it can: a member of the request, or of the gate client made of it, or a name taken out of either. */
const CATALOG = 'typeDescriptions|screeningRoles|analysisRoles|packPatterns|relationshipEnds|hiddenTypes|askPatterns|askPatternFind';
/** What the gate client calls the catalogs it takes from a request. */
const CLIENT_CATALOG = 'typeDescriptions|patterns|findPattern';
const EE_MEMBER = new RegExp(`(?:\\brequest\\??\\.(?:${CATALOG})|(?:\\bgate|\\bgateClientOf\\([\\w.]+\\))\\??\\.(?:${CLIENT_CATALOG}))\\b`, 'g');
const EE_TAKEN = /\{([^{}]*)\}\s*=\s*(gateClientOf\([\w.]+\)|(?:[\w.]+\.)?request\b(?![.(\w]))/g;
/** The catalogs a pattern takes out: what stands before a colon is the name of the member. */
const takenFrom = (names: string, from: string): number =>
  names.split(',').filter((name) => new RegExp(`^(?:${from.startsWith('gateClientOf') ? CLIENT_CATALOG : CATALOG})$`).test((name.split(':')[0] ?? '').trim())).length;
const eeReads = (code: string): number => (code.match(EE_MEMBER)?.length ?? 0) + [...code.matchAll(EE_TAKEN)].reduce((sum, [, names = '', from = '']) => sum + takenFrom(names, from), 0);

const codeOf = (text: string): string => text.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*|import )/.test(line)).join('\n');

/** The product files under a directory, from the root of the repository; the mapping module, which builds and narrows the model, and the test support are left out. */
const filesUnder = (directory: string): readonly string[] =>
  (readdirSync(new URL(directory, root), { recursive: true }) as string[])
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts') && !name.endsWith('.test.ts') && !/(^|\/)(testing|eval|mapping|db\/migrations)\//.test(name))
    .map((name) => `${directory}${name}`);

function readers(): Readonly<Record<string, number>> {
  const found: [string, number][] = [];
  for (const file of filesUnder('services/api/src/')) {
    const code = codeOf(textOf(file));
    if (API_READER.test(code)) found.push([file, code.match(API_READ)?.length ?? 0]);
  }
  for (const { name } of readdirSync(new URL('ee/', root), { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    if (!existsSync(new URL(`ee/${name}/src/`, root))) continue;
    for (const file of filesUnder(`ee/${name}/src/`)) {
      const reads = eeReads(codeOf(textOf(file)));
      if (reads > 0) found.push([file, reads]);
    }
  }
  return Object.fromEntries(found);
}

function disagreements(register: Readonly<Record<string, ReaderRow>>, found: Readonly<Record<string, number>>): readonly string[] {
  const unlisted = Object.keys(found).filter((file) => register[file] === undefined).map((file) => `${file} reads the mapping and has no row`);
  const changed = Object.entries(register).flatMap(([file, row]) => {
    if (found[file] === undefined) return [`${file} has a row and reads nothing`];
    return found[file] === row.reads ? [] : [`${file} has ${String(found[file])} reads, and its row says ${String(row.reads)}`];
  });
  return [...unlisted, ...changed];
}

const gone = ({ file, title }: ReaderProof): boolean => !textOf(file).includes(title);

describe('the register of every reader of the mapping', () => {
  it('has a row for every file that reads it, with the number of its reads, and no other', () => {
    expect(disagreements(MAPPING_READER_REGISTER, readers())).toEqual([]);
  });

  it('counts a catalog read as a member of the request or of its gate client and one taken out of either, and no other name', () => {
    expect(eeReads('input.scope.request.hiddenTypes?.(id); request.typeDescriptions(id);')).toBe(2);
    expect(eeReads('const { hiddenTypes } = request;\nconst { signal, packPatterns: patterns } = input.scope.request;')).toBe(2);
    expect(eeReads('const { patterns, readElements, typeDescriptions: describe } = gateClientOf(request);\nawait gate.findPattern?.(id); gateClientOf(scope.request).patterns;')).toBe(4);
    expect(eeReads('const { patterns } = request.askPatterns(id); const { hiddenTypes } = options; type T = Pick<ExtensionRequest, "hiddenTypes">;')).toBe(1);
  });

  it('fails for a reader without a row, a changed number of reads and a row of no reader', () => {
    const row: ReaderRow = { reads: 1, served: 'gate' };
    expect(disagreements({}, { 'a.ts': 1 })).toEqual(['a.ts reads the mapping and has no row']);
    expect(disagreements({ 'a.ts': row }, { 'a.ts': 2 })).toEqual(['a.ts has 2 reads, and its row says 1']);
    expect(disagreements({ 'a.ts': row }, {})).toEqual(['a.ts has a row and reads nothing']);
  });

  it('names for every reader that serves a view a test that is still there, and for the gate only files of the gate', () => {
    const rows = Object.entries(MAPPING_READER_REGISTER);
    const unproved = rows.filter(([, row]) => row.served === 'view' && row.proofs.length === 0).map(([file]) => file);
    expect(unproved).toEqual([]);
    expect(rows.flatMap(([, row]) => (row.served === 'view' ? row.proofs : [])).filter(gone)).toEqual([]);
    expect(gone({ file: 'services/api/src/registry/hidden-sweep.test.ts', title: 'a test that is not there' })).toBe(true);
    expect(rows.filter(([file, row]) => row.served === 'gate' && !/\/(gate|sources)\//.test(file)).map(([file]) => file)).toEqual([]);
  });
});
