import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DIRECT, PACKAGES, run, verifyArtifacts } from '../verify.mjs';
import { copyRoot, removeCopies, repoRoot } from './support.js';

afterEach(removeCopies);

const vendor = (root: string, file: string): string => join(root, 'vendor', 'neburyx-kit', file);
const VERSIONS: Readonly<Record<string, string>> = { contracts: '0.2.0', evals: '0.1.1', screening: '0.1.1' };
const tarball = (short: string): string => `neburyx-kit-${short}-${VERSIONS[short] ?? '0.1.0'}.tgz`;
const changeFile = (path: string, change: (text: string) => string): void => writeFileSync(path, change(readFileSync(path, 'utf8')));
const changeList = (root: string, change: (text: string) => string): void => changeFile(vendor(root, 'checksums.txt'), change);
const changeWorkspace = (root: string, change: (text: string) => string): void => changeFile(join(root, 'pnpm-workspace.yaml'), change);
const problems = (root: string): string[] => [...verifyArtifacts(root).problems];

describe('the vendored artifacts of this checkout', () => {
  it('pass, and each of the eight is printed with its SHA-256', () => {
    const result = verifyArtifacts(repoRoot);
    expect(result.problems).toEqual([]);
    expect(result.lines).toHaveLength(8);
    const listed = readFileSync(vendor(repoRoot, 'checksums.txt'), 'utf8')
      .split('\n')
      .filter((line) => /^[0-9a-f]{64} /.test(line))
      .map((line) => {
        const [sha, , nameAndVersion] = line.split(/ {2}/);
        return `${nameAndVersion} ${sha}`;
      });
    expect([...result.lines].sort()).toEqual(listed.sort());
    expect(PACKAGES).toHaveLength(8);
    expect(DIRECT).toHaveLength(6);
  });

  it('exit 0 from the command that the install runs, and print one line for each package', () => {
    const output: string[] = [];
    expect(run(repoRoot, (text) => output.push(text))).toBe(0);
    expect(output).toHaveLength(8);
  });
});

describe('a wrong or missing checksum', () => {
  it('fails the command and names the package with the expected and the actual SHA-256', () => {
    const root = copyRoot();
    appendFileSync(vendor(root, tarball('evals')), 'x');
    const result = spawnSync(process.execPath, [join(root, 'tools', 'kit-artifacts', 'verify.mjs')], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/kit artifacts: @neburyx-kit\/evals@0\.1\.1: SHA-256 is [0-9a-f]{64}, expected d7254f7721f1dfb38cb548a8b720e2584448e5407d2980418a825a423f48e890/);
  });

  it.each([
    ['a missing line', (text: string) => text.split('\n').filter((line) => !line.includes('-screening-')).join('\n'), '@neburyx-kit/screening: has no line in checksums.txt'],
    ['a repeated line', (text: string) => `${text}${text.split('\n').find((line) => line.includes('-evals-'))}\n`, '@neburyx-kit/evals: has more than one line in checksums.txt'],
    ['a malformed line', (text: string) => `${text}not a line\n`, 'a line is not'],
    ['a short SHA-256', (text: string) => text.replace(/^[0-9a-f]{64}( {2}neburyx-kit-evals)/m, 'abc$1'), 'a line is not'],
    ['a name that is not one of the eight', (text: string) => `${text}${'a'.repeat(64)}  neburyx-kit-other-0.1.0.tgz  @neburyx-kit/other@0.1.0  Apache-2.0\n`, '@neburyx-kit/other: is not one of the eight'],
    ['a version that differs from the file name', (text: string) => text.replace('@neburyx-kit/evals@0.1.1', '@neburyx-kit/evals@0.1.2'), '@neburyx-kit/evals@0.1.2: its file name is neburyx-kit-evals-0.1.1.tgz, expected neburyx-kit-evals-0.1.2.tgz'],
    ['a licence that differs from the tarball', (text: string) => text.replace(/(evals@0\.1\.1 {2})Apache-2\.0/, '$1MIT'), '@neburyx-kit/evals@0.1.1: the tarball declares the licence Apache-2.0, the line says MIT'],
  ])('fails on %s and names it', (_label, change, message) => {
    const root = copyRoot();
    changeList(root, change);
    expect(problems(root).join('\n')).toContain(message);
  });

  it('fails when a tarball is missing, when a file has no line, and when the list is missing', () => {
    const root = copyRoot();
    rmSync(vendor(root, tarball('screening')));
    writeFileSync(vendor(root, 'neburyx-kit-ninth-0.1.0.tgz'), 'x');
    const found = problems(root).join('\n');
    expect(found).toContain('@neburyx-kit/screening@0.1.1: the file neburyx-kit-screening-0.1.1.tgz is missing');
    expect(found).toContain('neburyx-kit-ninth-0.1.0.tgz: is in vendor/neburyx-kit and has no line in checksums.txt');
    rmSync(vendor(root, 'checksums.txt'));
    expect(problems(root)).toEqual(['vendor/neburyx-kit/checksums.txt: missing']);
  });

  it('fails when a tarball holds another package than its line names, even with a matching SHA-256', () => {
    const root = copyRoot();
    copyFileSync(vendor(root, tarball('contracts')), vendor(root, tarball('evals')));
    const contractsLine = readFileSync(vendor(root, 'checksums.txt'), 'utf8').split('\n').find((line) => line.includes('-contracts-')) ?? '';
    const sha = contractsLine.split(' ')[0] ?? '';
    changeList(root, (text) => text.replace(/^[0-9a-f]{64}( {2}neburyx-kit-evals)/m, `${sha}$1`));
    expect(problems(root).join('\n')).toContain('@neburyx-kit/evals@0.1.1: the tarball holds @neburyx-kit/contracts@0.2.0');
  });
});

describe('the pins of the workspace', () => {
  it.each([
    ['an override that points to another file', (text: string) => text.replace('neburyx-kit-evals-0.1.1.tgz', 'neburyx-kit-evals-0.1.2.tgz'), '@neburyx-kit/evals@0.1.1: the override is file:vendor/neburyx-kit/neburyx-kit-evals-0.1.2.tgz, expected file:vendor/neburyx-kit/neburyx-kit-evals-0.1.1.tgz'],
    ['an override that is missing', (text: string) => text.split('\n').filter((line) => !line.includes('@neburyx-kit/screening')).join('\n'), '@neburyx-kit/screening@0.1.1: has no entry in the overrides'],
    ['an override for a package that is not one of the eight', (text: string) => `${text}  '@neburyx-kit/other': file:vendor/neburyx-kit/x.tgz\n`, '@neburyx-kit/other: has an override and is not one of the eight'],
  ])('fail on %s and name the package', (_label, change, message) => {
    const root = copyRoot();
    changeWorkspace(root, change);
    expect(problems(root).join('\n')).toContain(message);
  });

  it.each([
    ['a dependency that points to another file', (manifest: { dependencies: Record<string, string> }) => void (manifest.dependencies['@neburyx-kit/evals'] = '0.1.0'), '@neburyx-kit/evals@0.1.1: the dependency of tools/kit-artifacts is 0.1.0'],
    ['a dependency on a package that is pinned only through agent-kit', (manifest: { dependencies: Record<string, string> }) => void (manifest.dependencies['@neburyx-kit/screening'] = 'file:../../vendor/neburyx-kit/neburyx-kit-screening-0.1.1.tgz'), '@neburyx-kit/screening@0.1.1: is a dependency of tools/kit-artifacts'],
    ['a direct package left out', (manifest: { dependencies: Record<string, string> }) => void delete manifest.dependencies['@neburyx-kit/contracts'], '@neburyx-kit/contracts@0.2.0: the dependency of tools/kit-artifacts is undefined'],
  ])('fail on %s and name the package', (_label, change, message) => {
    const root = copyRoot();
    changeFile(join(root, 'tools', 'kit-artifacts', 'package.json'), (text) => {
      const manifest: { dependencies: Record<string, string> } = JSON.parse(text);
      change(manifest);
      return JSON.stringify(manifest);
    });
    expect(problems(root).join('\n')).toContain(message);
  });
});

describe('the lockfile and the other places a pin could hide', () => {
  const changeLock = (root: string, change: (text: string) => string): void => changeFile(join(root, 'pnpm-lock.yaml'), change);
  const evalsKey = "'@neburyx-kit/evals@file:vendor/neburyx-kit/neburyx-kit-evals-0.1.1.tgz':";

  it.each([
    ['a lock override for another file', (text: string) => text.replace(/(overrides:[\s\S]*?evals': )file:\S+/, '$1file:vendor/neburyx-kit/other.tgz'), '@neburyx-kit/evals@0.1.1: the overrides of pnpm-lock.yaml say file:vendor/neburyx-kit/other.tgz'],
    ['a lock entry resolved from another place', (text: string) => text.replace(evalsKey, "'@neburyx-kit/evals@file:elsewhere/evals.tgz':"), '@neburyx-kit/evals@0.1.1: pnpm-lock.yaml resolves it from file:elsewhere/evals.tgz'],
    ['a lock entry with no integrity', (text: string) => text.replace(/(neburyx-kit-evals-0\.1\.1\.tgz':\n\s+resolution: \{)integrity: sha512-[^,]+, /, '$1'), '@neburyx-kit/evals@0.1.1: pnpm-lock.yaml records no sha512 integrity'],
    ['a lock entry for a kit package outside the eight', (text: string) => text.replace(evalsKey, "'@neburyx-kit/evals@file:vendor/neburyx-kit/neburyx-kit-evals-0.1.1.tgz':\n    resolution: {integrity: sha512-AA==, tarball: file:vendor/neburyx-kit/neburyx-kit-evals-0.1.1.tgz}\n\n  '@neburyx-kit/extra@file:vendor/neburyx-kit/x.tgz':"), '@neburyx-kit/extra: is resolved in pnpm-lock.yaml and is not one of the eight'],
  ])('fail on %s and name the package', (_label, change, message) => {
    const root = copyRoot();
    changeLock(root, change);
    expect(problems(root).join('\n')).toContain(message);
  });

  it('leaves the lockfile to pnpm at install time, so a version bump can install, and still reads it for the check and the CI job', () => {
    const root = copyRoot();
    changeLock(root, (text) => text.split('neburyx-kit-evals-0.1.1.tgz').join('neburyx-kit-evals-0.0.9.tgz'));
    expect([...verifyArtifacts(root, { lockfile: false }).problems]).toEqual([]);
    expect(problems(root).join('\n')).toContain('@neburyx-kit/evals@0.1.1: the overrides of pnpm-lock.yaml say');
    const result = spawnSync(process.execPath, [join(root, 'tools', 'kit-artifacts', 'verify.mjs')], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(spawnSync(process.execPath, [join(root, 'tools', 'kit-artifacts', 'verify.mjs'), '--lockfile'], { encoding: 'utf8' }).status).toBe(1);
  });

  it('fails on a kit package named in another form in the workspace file, in the root manifest, or by a pnpmfile', () => {
    const root = copyRoot();
    changeWorkspace(root, (text) => `${text}  "@neburyx-kit/evals": file:vendor/other.tgz\n`);
    expect(problems(root).join('\n')).toContain('pnpm-workspace.yaml: a line names a kit package in a form this check does not read');
    const second = copyRoot();
    changeFile(join(second, 'package.json'), (text) => text.replace('"scripts"', '"resolutions": { "@neburyx-kit/evals": "file:x.tgz" },\n  "scripts"'));
    expect(problems(second).join('\n')).toContain('package.json: names a kit package');
    const third = copyRoot();
    writeFileSync(join(third, '.pnpmfile.mjs'), 'export default {};\n');
    expect(problems(third).join('\n')).toContain('.pnpmfile.mjs: exists');
    const fourth = copyRoot();
    changeWorkspace(fourth, (text) => `${text}pnpmfile: ./hook.cjs\n`);
    expect(problems(fourth).join('\n')).toContain('pnpm-workspace.yaml: sets a pnpmfile');
  });
});

describe('the script that runs before the install', () => {
  it('imports nothing but built-in modules and its own files, so it runs before anything is installed', () => {
    for (const file of ['verify.mjs', 'tarball.mjs']) {
      const specifiers = [...readFileSync(join(repoRoot, 'tools', 'kit-artifacts', file), 'utf8').matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1] ?? '');
      expect(specifiers.length).toBeGreaterThan(0);
      expect(specifiers.filter((specifier) => !specifier.startsWith('node:') && !specifier.startsWith('./'))).toEqual([]);
    }
  });

  it('is what the root package runs as preinstall and as check:kit-artifacts', () => {
    const scripts: Record<string, string> = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts;
    expect(scripts['preinstall']).toBe('node tools/kit-artifacts/verify.mjs');
    expect(scripts['check:kit-artifacts']).toBe('node tools/kit-artifacts/verify.mjs --lockfile');
  });
});
