import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FINDING_CODES } from '@neburyx/ee-evidence';
import { describe, expect, it } from 'vitest';
import { missingTests, privateIdentifierIn, rowsOf, type Row } from './testing/readme-table.js';

const here = dirname(fileURLToPath(import.meta.url));
const suite = resolve(here, '..');
const text = (path: string): string => readFileSync(path, 'utf8');
const docs = text(resolve(suite, '../../docs/evidence-packs.md'));
const architecture = text(resolve(suite, '../../docs/technical-architecture.md'));
const readme = text(resolve(suite, 'README.md'));
const rows = rowsOf(readme.slice(readme.indexOf('## Named tests')));

const sourcesOf = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sourcesOf(join(directory, entry.name)) : entry.name.endsWith('.ts') ? [join(directory, entry.name)] : []));

/** The finding codes the page has no line for: a row of its table whose first cell is the code. */
export function undocumentedCodes(page: string, codes: readonly string[]): string[] {
  return codes.filter((code) => !page.includes(`| \`${code}\` |`));
}

/** The first file of a list that holds a private identifier, with the identifier. */
export function privateIn(files: Readonly<Record<string, string>>): string | undefined {
  for (const [name, content] of Object.entries(files)) {
    const found = privateIdentifierIn(content);
    if (found !== undefined) return `${name}: ${found}`;
  }
  return undefined;
}

/** The mitigations of the "Evidence-pack tampering" row of the threat table. */
export function tamperingMitigationsOf(architectureText: string): string[] {
  const row = architectureText.split('\n').find((line) => line.startsWith('| Evidence-pack tampering |'));
  const cell = row?.split('|')[2]?.trim();
  return cell === undefined ? [] : cell.split(';').map((part) => part.trim());
}

/** The named tests each mitigation relies on, by what the row proves. */
const MITIGATION_PROOFS: Readonly<Record<string, readonly string[]>> = {
  '`SHA256SUMS` plus a manifest hash': ['A pack holds the six files, lists them in `SHA256SUMS` and states that it is not a legal archive', 'A downloaded pack is the stored bytes, passes `verify-pack`, and its pack hash is the one in the answer, the record and the summary', 'Each way of changing, removing or adding a file, rewriting the sums, editing the manifest, using another key or damaging the zip fails `verify-pack` with its own finding', 'A stored zip of the local store changed on its disk by a byte is refused as damaged on read and download, serves no byte and leaves a refusal event'],
  '`verify-pack`': ['A pack made by the capture route passes `verify-pack` and carries the pack hash of the answer', 'Each way of changing, removing or adding a file, rewriting the sums, editing the manifest, using another key or damaging the zip fails `verify-pack` with its own finding', 'Every finding the verifier can report is produced by at least one case'],
  'append-only storage': ['A stored row is refused every update and delete, by the application login and by the owner', 'The local store reads back byte for byte and refuses a changed file, over a real Postgres', 'Two appends of one id at once leave one file and one row', 'The member check and the duplicate check fail for a store that removes or overwrites'],
};

/** The problems of the mapping of the mitigations of a row to named tests: a mitigation without a mapping, a mapping without a mitigation, a mapped test that has no row or is not declared in its file. */
export function mappingProblems(mitigations: readonly string[], mapping: Readonly<Record<string, readonly string[]>>, table: readonly Row[], read: (file: string) => string): string[] {
  const problems: string[] = [];
  for (const mitigation of mitigations) if (mapping[mitigation] === undefined) problems.push(`no tests are mapped to: ${mitigation}`);
  for (const mitigation of Object.keys(mapping)) if (!mitigations.includes(mitigation)) problems.push(`a mapping for a mitigation the row no longer has: ${mitigation}`);
  for (const [mitigation, proofs] of Object.entries(mapping)) {
    for (const proof of proofs) {
      const row = table.find((candidate) => candidate.proves === proof);
      if (row === undefined) problems.push(`${mitigation}: no row of the table says: ${proof}`);
      else if (missingTests([row], read).length > 0) problems.push(`${mitigation}: the test of the row is not declared in its file: ${proof}`);
    }
  }
  return problems;
}

/** The promises of the evidence pack code and the words of the row of the table that proves each. */
const PROMISES: readonly (readonly [string, string])[] = [
  ['the manifest and the files of a pack', 'holds the six files'],
  ['the pack hash kept outside the pack', 'carries the pack hash of the answer'],
  ['the signature', 'using another key'],
  ['the not-a-legal-archive wording', 'not a legal archive'],
  ['capture', 'audit write that fails refuses the capture'],
  ['read and download', 'downloaded pack is the stored bytes'],
  ['the append-only store', 'refused every update and delete'],
  ['the conformance suite', 'conformance suite is written against the interface'],
  ['offline verification', 'passes `verify-pack`'],
  ['partial capture', 'says partial'],
  ['unavailable evidence', 'is listed as absent'],
  ['tamper detection', 'Each way of changing'],
  ['the stored hash', 'is refused as damaged on read and download'],
  ['the caller proof in both editions', 'says so on the status route'],
  ['the measurement of a large pack', 'exactly the three limits'],
  ['the picture of the view', 'view.png'],
];

/** The promises that have no row in the table. */
export function promisesWithoutRow(promises: readonly (readonly [string, string])[], table: readonly Row[]): string[] {
  return promises.filter(([, words]) => !table.some((row) => row.proves.includes(words))).map(([promise]) => promise);
}

const read = (file: string): string => text(resolve(suite, file));

describe('the page about evidence packs', () => {
  it('has a line for every finding the verifier can report, and finds a code that has none', () => {
    expect(undocumentedCodes(docs, FINDING_CODES)).toEqual([]);
    expect(undocumentedCodes(docs, [...FINDING_CODES, 'a-new-code'])).toEqual(['a-new-code']);
    expect(undocumentedCodes(docs.replace('| `wrong-key` |', '| wrong-key |'), FINDING_CODES)).toEqual(['wrong-key']);
  });

  it('lists the files of a pack, the fields of the manifest a reviewer reads, the command with its exit codes and what verification does not prove', () => {
    for (const words of ['`manifest.json`', '`elements.jsonl`', '`evidence.jsonl`', '`queries.jsonl`', '`view.png`', '`SHA256SUMS`', '`SHA256SUMS.sig`', 'captureWindow', 'sourceReadContext', 'completeness', 'retention', 'signingKeyId', '`notice`', 're-runnable capture and not a snapshot', 'neburyx verify-pack <pack-file> --public-key <key-file>', '| `0` |', '| `1` |', '| `2` |', 'that the data in the pack is true', 'who held the key', 'append-only']) {
      expect(docs, words).toContain(words);
    }
  });
});

describe('what the docs, the README and the sources may say', () => {
  it('holds no private identifier, coverage tag or private repository in the page, the README or any source of the suite', () => {
    const files: Record<string, string> = { 'docs/evidence-packs.md': docs, 'README.md': readme };
    for (const path of sourcesOf(resolve(suite, 'src'))) files[path] = text(path);
    expect(privateIn(files)).toBeUndefined();
  });

  it('finds an identifier in any of the files', () => {
    const planId = ['EP', '1'].join('-');
    const tag = ['S', '1a'].join('');
    expect(privateIn({ a: 'fine', b: `a plan item ${planId}` })).toBe(`b: ${planId}`);
    expect(privateIn({ a: `the ${tag} row` })).toBe(`a: ${tag}`);
  });
});

describe('the "Evidence-pack tampering" row of the threat table', () => {
  it('has three mitigations, and each is mapped to named tests of the suite that exist', () => {
    const mitigations = tamperingMitigationsOf(architecture);
    expect(mitigations).toHaveLength(3);
    expect(mappingProblems(mitigations, MITIGATION_PROOFS, rows, read)).toEqual([]);
  });

  it('fails for a mitigation with no mapping, a mapping with no mitigation, a mapped test with no row and one the file does not declare', () => {
    const mitigations = tamperingMitigationsOf(architecture);
    expect(mappingProblems([...mitigations, 'a new mitigation'], MITIGATION_PROOFS, rows, read)).toEqual(['no tests are mapped to: a new mitigation']);
    expect(mappingProblems(mitigations.slice(1), MITIGATION_PROOFS, rows, read)).toHaveLength(1);
    expect(mappingProblems(mitigations, { ...MITIGATION_PROOFS, 'append-only storage': ['a promise that has no row'] }, rows, read)).toEqual(['append-only storage: no row of the table says: a promise that has no row']);
    const elsewhere = rows.map((row) => (row.file === 'src/tamper.test.ts' ? { ...row, title: 'a title that the file does not declare' } : row));
    expect(mappingProblems(mitigations, MITIGATION_PROOFS, elsewhere, read).length).toBeGreaterThan(0);
  });

  it('is found in the document', () => {
    expect(architecture).toContain('| Evidence-pack tampering |');
  });
});

describe('the promises of the evidence pack code', () => {
  it('each has a row in the table of named tests', () => {
    expect(promisesWithoutRow(PROMISES, rows)).toEqual([]);
  });

  it('finds the promise whose row is gone', () => {
    expect(promisesWithoutRow(PROMISES, rows.filter((row) => !row.proves.includes('says partial')))).toEqual(['partial capture']);
  });
});
