import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { chainsOf, graphologyProblems, isAllowed, libraryVersions, licenceProblems, noticesProblems, packagesOf, parseExceptions, pathProblems, requiredNotices, run, tarballProblems, type Exception, type PackageLicence } from '../licences.mjs';
import { copyRoot, removeCopies, repoRoot } from './support.js';

afterEach(removeCopies);

const exceptionText = readFileSync(join(repoRoot, 'tools', 'kit-artifacts', 'licence-exceptions.txt'), 'utf8');
const exceptions = parseExceptions(exceptionText).entries;
const noticesText = readFileSync(join(repoRoot, 'THIRD-PARTY-NOTICES.md'), 'utf8');
const noticeText = readFileSync(join(repoRoot, 'NOTICE'), 'utf8');
const pkg = (name: string, version: string, licence: string): PackageLicence => ({ name, version, licence });
const tree = (...entries: PackageLicence[]): ReturnType<typeof packagesOf> => packagesOf(entries.reduce<Record<string, { name: string; versions: string[] }[]>>((found, entry) => ({ ...found, [entry.licence]: [...(found[entry.licence] ?? []), { name: entry.name, versions: [entry.version] }] }), {}));
const listedPackages = tree(...exceptions.map((entry) => pkg(entry.name, entry.version, entry.licence)));

describe('the licence rule', () => {
  it.each([
    ['MIT', true],
    ['Apache-2.0', true],
    ['(MIT OR GPL-3.0)', true],
    ['MIT AND BSD-3-Clause', true],
    ['MIT AND GPL-3.0', false],
    ['GPL-3.0', false],
    ['UNLICENSED', false],
    ['OFL-1.1', false],
    ['Python-2.0', false],
    ['Unlicense', false],
  ])('judges %s as %s', (expression, allowed) => {
    expect(isAllowed(expression)).toBe(allowed);
  });

  it('passes the listed packages and a permissive tree', () => {
    expect(licenceProblems([...listedPackages, pkg('zod', '4.6.7', 'MIT')], exceptions)).toEqual([]);
  });

  it.each([
    ['GPL-3.0', 'copyleft@1.0.0: the licence GPL-3.0 is not allowed and has no listed exception'],
    ['UNLICENSED', 'copyleft@1.0.0: the licence UNLICENSED is not allowed and has no listed exception'],
    ['OFL-1.1', 'copyleft@1.0.0: the licence OFL-1.1 is not allowed and has no listed exception'],
    ['Python-2.0', 'copyleft@1.0.0: the licence Python-2.0 is not allowed and has no listed exception'],
    ['Unlicense', 'copyleft@1.0.0: the licence Unlicense is not allowed and has no listed exception'],
  ])('fails a new package under %s and names it, its version and its licence', (licence, message) => {
    expect(licenceProblems([...listedPackages, pkg('copyleft', '1.0.0', licence)], exceptions)).toEqual([message]);
  });

  it('fails an exception whose version differs, and one whose licence differs', () => {
    const newer = listedPackages.map((entry) => (entry.name === 'argparse' ? pkg('argparse', '2.0.2', entry.licence) : entry));
    expect(licenceProblems(newer, exceptions)).toEqual(['argparse@2.0.2: the licence Python-2.0 is not allowed and has no listed exception', 'argparse@2.0.1: a listed exception for a package that is not in the tree']);
    const other = listedPackages.map((entry) => (entry.name === 'tweetnacl' ? pkg('tweetnacl', '0.14.5', 'GPL-3.0') : entry));
    expect(licenceProblems(other, exceptions)).toEqual(['tweetnacl@0.14.5: the licence is GPL-3.0, the listed exception says Unlicense']);
  });

  it('reads the tree that pnpm prints, once for each name and version', () => {
    expect(tree(pkg('a', '1.0.0', 'MIT'), pkg('a', '1.0.0', 'MIT'), pkg('b', '2.0.0', 'ISC'))).toEqual([pkg('a', '1.0.0', 'MIT'), pkg('b', '2.0.0', 'ISC')]);
  });
});

describe('the list of exceptions', () => {
  it('holds the five approved packages, each with every one of its full paths', () => {
    const lines = exceptions.map((entry) => `${entry.name}@${entry.version} ${entry.licence} via ${entry.via}`);
    expect([...new Set(lines.map((line) => line.split(' via ')[0]))]).toEqual(['@fontsource/inter@5.3.0 OFL-1.1', '@fontsource/ibm-plex-mono@5.3.0 OFL-1.1', 'argparse@2.0.1 Python-2.0', 'fast-sha256@1.3.0 Unlicense', 'tweetnacl@0.14.5 Unlicense']);
    expect(lines).toContain('argparse@2.0.1 Python-2.0 via @neburyx/api > graphile-worker@0.18.0 > cosmiconfig@8.3.6 > js-yaml@4.3.2');
    expect(lines.filter((line) => line.startsWith('fast-sha256'))).toHaveLength(9);
    expect(lines.filter((line) => line.startsWith('tweetnacl'))).toHaveLength(2);
    expect(parseExceptions(exceptionText).problems).toEqual([]);
  });

  it.each([
    ['no approval', 'x@1.0.0 | Unlicense | | reason | via y@1.0.0'],
    ['no path', 'x@1.0.0 | Unlicense | approved by someone, 2026-12-03 | reason'],
    ['no version', 'x | Unlicense | approved by someone, 2026-12-03 | reason | via y@1.0.0'],
    ['no reason', 'x@1.0.0 | Unlicense | approved by someone, 2026-12-03 |  | via y@1.0.0'],
  ])('reports a line with %s', (_label, line) => {
    expect(parseExceptions(line).problems).toHaveLength(1);
    expect(parseExceptions(line).entries).toEqual([]);
  });
});

describe('the dependency path of an exception', () => {
  const output = (...chains: string[]): string => `${chains.join('\n')}\n`;
  const fast = exceptions.filter((entry) => entry.name === 'fast-sha256');
  const id = 'fast-sha256@1.3.0';

  const recorded = fast.map((entry) => `${entry.via} > ${id}`);

  it('passes when every path that reaches the package is a recorded one', () => {
    const text = output(...recorded, '@neburyx/ee-ai-runtime > @anthropic-ai/sdk@1.8.0 > other@1.0.0');
    expect(chainsOf(text, id)).toHaveLength(recorded.length);
    expect(pathProblems(fast, new Map([[id, chainsOf(text, id)]]))).toEqual([]);
  });

  it('fails a new path and names it, also one that only ends like a recorded path', () => {
    const extra = `@neburyx/api > new-parent@1.0.0 > ${recorded[0]}`;
    const chains = chainsOf(output(...recorded, extra), id);
    expect(pathProblems(fast, new Map([[id, chains]]))).toEqual([`${id}: reached through ${extra}, which is not a recorded path`]);
    expect(pathProblems(fast, new Map([[id, chainsOf(output(...recorded, `@neburyx/api > new-parent@1.0.0 > fast-sha256@1.3.0`), id)]]))).toHaveLength(1);
  });

  it('fails a recorded path that no longer reaches the package', () => {
    const chains = chainsOf(output(...recorded.slice(1)), id);
    expect(pathProblems(fast, new Map([[id, chains]]))).toEqual([`${id}: the recorded path ${recorded[0]} is no longer a path to it`]);
  });

  it('fails a different version of the parent on the path, and a package that no path reaches', () => {
    const chains = chainsOf(output('@neburyx/ee-ai-runtime > @anthropic-ai/sdk@1.9.0 > standardwebhooks@1.1.1 > fast-sha256@1.3.0'), id);
    expect(pathProblems(fast, new Map([[id, chains]])).length).toBeGreaterThan(0);
    expect(pathProblems(fast, new Map())).toEqual([`${id}: no dependency path to it was found`]);
  });

  it('binds a typeface to the web app that declares it', () => {
    const inter = exceptions.filter((entry) => entry.name === '@fontsource/inter');
    expect(pathProblems(inter, new Map([['@fontsource/inter@5.3.0', ['@neburyx/web > @fontsource/inter@5.3.0']]]))).toEqual([]);
    expect(pathProblems(inter, new Map([['@fontsource/inter@5.3.0', ['@neburyx/other > @fontsource/inter@5.3.0']]]))).toHaveLength(2);
  });
});

describe('the vendored tarballs', () => {
  const planted = (root: string, files: Record<string, string>): void => {
    const folder = join(root, 'stage');
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(join(folder, 'package'), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, 'package', name), text);
    const file = readFileSync(join(root, 'vendor', 'neburyx-kit', 'checksums.txt'), 'utf8').split('\n').find((line) => line.includes('-evals-'))?.split(' ')[2] ?? '';
    expect(spawnSync('tar', ['-czf', join(root, 'vendor', 'neburyx-kit', file), '-C', folder, 'package']).status).toBe(0);
  };
  const manifest = (license: string): string => JSON.stringify({ name: '@neburyx-kit/evals', version: '0.1.0', license });

  it('pass when every one holds LICENSE and NOTICE and declares Apache-2.0', () => {
    expect(tarballProblems(repoRoot)).toEqual([]);
  });

  it('fail on a missing LICENSE, a missing NOTICE and another licence, and name the package', () => {
    const root = copyRoot();
    planted(root, { 'package.json': manifest('MIT'), NOTICE: 'n' });
    expect(tarballProblems(root)).toEqual(['@neburyx-kit/evals@0.1.0: the tarball holds no LICENSE file', '@neburyx-kit/evals@0.1.0: the tarball does not declare Apache-2.0']);
    planted(root, { 'package.json': manifest('Apache-2.0'), LICENSE: 'l' });
    expect(tarballProblems(root)).toEqual(['@neburyx-kit/evals@0.1.0: the tarball holds no NOTICE file']);
  });
});

describe('the public-registry packages of graph-analysis', () => {
  it('fail when one of the eight is missing from the production tree, naming it', () => {
    const all = ['graphology', 'graphology-communities-louvain', 'graphology-types', 'graphology-indices', 'graphology-utils', 'mnemonist', 'obliterator', 'pandemonium'].map((name) => ({ name }));
    expect(graphologyProblems(all)).toEqual([]);
    expect(graphologyProblems(all.filter((entry) => entry.name !== 'pandemonium'))).toEqual(['pandemonium: a package that graph-analysis brings is not in the production tree']);
  });
});

describe('the notices', () => {
  const versions: Record<string, string> = { graphology: '0.26.0', 'graphology-communities-louvain': '2.0.2', 'graphology-types': '0.24.8', 'graphology-indices': '0.17.1', 'graphology-utils': '2.5.2', mnemonist: '0.39.8', obliterator: '2.0.5', pandemonium: '2.4.1' };
  const required = requiredNotices(libraryVersions(repoRoot), Object.entries(versions).map(([name, version]) => pkg(name, version, 'MIT')), exceptions as readonly Exception[]);

  it('name the eight libraries, the eight public-registry packages and the three excepted server packages', () => {
    expect(required.map((entry) => entry.name)).toEqual([
      '@neburyx-kit/contracts', '@neburyx-kit/llm-runtime', '@neburyx-kit/llm-providers', '@neburyx-kit/grounded-answers', '@neburyx-kit/agent-kit', '@neburyx-kit/evals', '@neburyx-kit/graph-analysis', '@neburyx-kit/screening',
      'graphology', 'graphology-communities-louvain', 'graphology-types', 'graphology-indices', 'graphology-utils', 'mnemonist', 'obliterator', 'pandemonium',
      '@fontsource/inter', '@fontsource/ibm-plex-mono', 'argparse', 'fast-sha256', 'tweetnacl',
    ]);
    expect(noticesProblems(noticesText, noticeText, required)).toEqual([]);
  });

  it.each(required.filter((entry) => !entry.name.startsWith('@fontsource')).map((entry) => entry.name))('fail when the line of %s is removed, and name it', (name) => {
    const without = noticesText.split('\n').filter((line) => !line.startsWith(`- \`${name}\` `)).join('\n');
    expect(noticesProblems(without, noticeText, required).join('\n')).toContain(`${name}@`);
  });

  it('fail when a version or a licence is not the one in the line, and when NOTICE lacks the pointer or the attribution', () => {
    expect(noticesProblems(noticesText.replace('`graphology` 0.26.0, MIT', '`graphology` 0.26.0, ISC'), noticeText, required).join('\n')).toContain('graphology@0.26.0');
    expect(noticesProblems(noticesText, 'Neburyx', required)).toEqual(['NOTICE: does not point to THIRD-PARTY-NOTICES.md', 'NOTICE: does not carry the attribution of the Neburyx Kit libraries']);
  });

  it('open with a sentence that covers the server, not only the web app', () => {
    expect(noticesText).toContain('and the server carries the libraries below');
  });
});

describe('the check on the real tree', () => {
  it('exits 0, counts the packages, names the five exceptions and the public-registry packages', () => {
    const output: string[] = [];
    expect(run(repoRoot, (text) => output.push(text))).toBe(0);
    const text = output.join('');
    expect(text).toMatch(/\d+ production packages checked/);
    for (const name of ['@fontsource/inter@5.3.0', '@fontsource/ibm-plex-mono@5.3.0', 'argparse@2.0.1', 'fast-sha256@1.3.0', 'tweetnacl@0.14.5', 'graphology@0.26.0', 'graphology-communities-louvain@2.0.2', 'graphology-types@0.24.8', 'mnemonist@0.39.8', 'obliterator@2.0.5', 'pandemonium@2.4.1']) expect(text).toContain(name);
  });

  it('is the root script check:kit-licences', () => {
    const scripts: Record<string, string> = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts;
    expect(scripts['check:kit-licences']).toBe('node tools/kit-artifacts/licences.mjs');
  });
});
