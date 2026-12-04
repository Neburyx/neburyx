import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkResolutions } from './resolutions.mjs';
import { readManifest, readTarballFiles } from './tarball.mjs';

export const PACKAGES = ['contracts', 'llm-runtime', 'llm-providers', 'grounded-answers', 'agent-kit', 'evals', 'graph-analysis', 'screening'];
export const DIRECT = ['contracts', 'llm-runtime', 'llm-providers', 'grounded-answers', 'agent-kit', 'evals'];
const SCOPE = '@neburyx-kit/';
const FOLDER = 'vendor/neburyx-kit';
const LINE = /^([0-9a-f]{64}) {2}(\S+) {2}(@neburyx-kit\/[a-z-]+)@(\d+\.\d+\.\d+) {2}(\S+)$/;

const fileName = (short, version) => `neburyx-kit-${short}-${version}.tgz`;

/** Reads the `overrides` of pnpm-workspace.yaml as a name to specifier map (only the plain `'name': value` lines this repository writes). */
function overridesOf(text) {
  const start = text.split('\n').findIndex((line) => line === 'overrides:');
  const found = new Map();
  if (start === -1) return found;
  for (const line of text.split('\n').slice(start + 1)) {
    if (!line.startsWith(' ')) break;
    const match = /^ {2}'?([^':]+)'?: (.+)$/.exec(line);
    if (match !== null) found.set(match[1], match[2].trim());
  }
  return found;
}

/** The `@neburyx-kit/` package entries of pnpm-lock.yaml: key to the line of its resolution. */
function lockedKitPackages(text) {
  const lines = text.split('\n');
  const found = [];
  let section = '';
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\S.*:$/.test(lines[index])) section = lines[index];
    const key = section === 'packages:' ? /^ {2}'?(@neburyx-kit\/[a-z-]+)@(\S+?)'?:$/.exec(lines[index]) : null;
    if (key !== null) found.push({ name: key[1], from: key[2], resolution: lines[index + 1] ?? '' });
  }
  return found;
}

/**
 * Checks the vendored artifacts of a checkout: the folder holds exactly the eight tarballs and `checksums.txt`, each file matches its line (SHA-256, name, version, licence), and the workspace points every name at its file; with `lockfile` (the default of the function, the flag `--lockfile` of the command) the lockfile must agree too, including every importer and snapshot that resolves a kit package.
 * Plain Node with no dependency: it runs before anything is installed.
 */
export function verifyArtifacts(root, options = {}) {
  const checkLock = options.lockfile ?? true;
  const problems = [];
  const lines = [];
  const folder = join(root, FOLDER);
  const listPath = join(folder, 'checksums.txt');
  const fail = (subject, message) => problems.push(`${subject}: ${message}`);
  if (!existsSync(listPath)) return { problems: [`${FOLDER}/checksums.txt: missing`], lines };
  const entries = new Map();
  for (const raw of readFileSync(listPath, 'utf8').split('\n')) {
    if (raw === '' || raw.startsWith('#')) continue;
    const match = LINE.exec(raw);
    if (match === null) {
      fail(`${FOLDER}/checksums.txt`, `a line is not "<sha256>  <file>  <name>@<version>  <licence>": ${raw.slice(0, 80)}`);
      continue;
    }
    const [, sha256, file, name, version, licence] = match;
    const short = name.slice(SCOPE.length);
    if (!PACKAGES.includes(short)) fail(name, 'is not one of the eight vendored packages');
    else if (entries.has(short)) fail(name, 'has more than one line in checksums.txt');
    else entries.set(short, { sha256, file, name, version, licence });
  }
  for (const short of PACKAGES) if (!entries.has(short)) fail(`${SCOPE}${short}`, 'has no line in checksums.txt');
  const present = existsSync(folder) ? readdirSync(folder).filter((name) => name !== 'checksums.txt') : [];
  const listed = new Set([...entries.values()].map((entry) => entry.file));
  for (const name of present) if (!listed.has(name)) fail(name, `is in ${FOLDER} and has no line in checksums.txt`);
  for (const short of PACKAGES) {
    const entry = entries.get(short);
    if (entry === undefined) continue;
    const label = `${entry.name}@${entry.version}`;
    if (entry.file !== fileName(short, entry.version)) fail(label, `its file name is ${entry.file}, expected ${fileName(short, entry.version)}`);
    if (!present.includes(entry.file)) {
      fail(label, `the file ${entry.file} is missing from ${FOLDER}`);
      continue;
    }
    const bytes = readFileSync(join(folder, entry.file));
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== entry.sha256) {
      fail(label, `SHA-256 is ${actual}, expected ${entry.sha256}`);
      continue;
    }
    const manifest = readManifest(readTarballFiles(bytes));
    if (manifest === undefined) fail(label, 'the tarball holds no readable package.json');
    else if (manifest.name !== entry.name || manifest.version !== entry.version) fail(label, `the tarball holds ${String(manifest.name)}@${String(manifest.version)}`);
    else if (manifest.license !== entry.licence) fail(label, `the tarball declares the licence ${String(manifest.license)}, the line says ${entry.licence}`);
    else lines.push(`${label} ${actual}`);
  }
  const overrides = overridesOf(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'));
  const direct = JSON.parse(readFileSync(join(root, 'tools/kit-artifacts/package.json'), 'utf8')).dependencies ?? {};
  for (const short of PACKAGES) {
    const entry = entries.get(short);
    if (entry === undefined) continue;
    const label = `${entry.name}@${entry.version}`;
    const wanted = `file:${FOLDER}/${entry.file}`;
    if (!overrides.has(entry.name)) fail(label, 'has no entry in the overrides of pnpm-workspace.yaml');
    else if (overrides.get(entry.name) !== wanted) fail(label, `the override is ${overrides.get(entry.name)}, expected ${wanted}`);
    if (DIRECT.includes(short)) {
      if (direct[entry.name] !== `file:../../${FOLDER}/${entry.file}`) fail(label, `the dependency of tools/kit-artifacts is ${String(direct[entry.name])}, expected file:../../${FOLDER}/${entry.file}`);
    } else if (direct[entry.name] !== undefined) fail(label, 'is a dependency of tools/kit-artifacts; it is pinned only through agent-kit');
  }
  const lockPath = join(root, 'pnpm-lock.yaml');
  const lockText = existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : '';
  if (!checkLock) {
    // the install-time run leaves the lockfile to pnpm, which rewrites it during a version change
  } else if (lockText === '') fail('pnpm-lock.yaml', 'is missing or empty');
  else {
    const locked = overridesOf(lockText);
    for (const short of PACKAGES) {
      const entry = entries.get(short);
      if (entry !== undefined && locked.get(`${SCOPE}${short}`) !== `file:${FOLDER}/${entry.file}`) fail(`${entry.name}@${entry.version}`, `the overrides of pnpm-lock.yaml say ${String(locked.get(entry.name))}, expected file:${FOLDER}/${entry.file}`);
    }
    for (const name of locked.keys()) if (name.startsWith(SCOPE) && !PACKAGES.includes(name.slice(SCOPE.length))) fail(name, 'has an override in pnpm-lock.yaml and is not one of the eight vendored packages');
    const packages = lockedKitPackages(lockText);
    for (const short of PACKAGES) {
      const entry = entries.get(short);
      if (entry === undefined) continue;
      const label = `${entry.name}@${entry.version}`;
      const found = packages.filter((candidate) => candidate.name === entry.name);
      if (found.length !== 1) fail(label, `pnpm-lock.yaml holds ${found.length} package entries for it, expected 1`);
      else if (found[0].from !== `file:${FOLDER}/${entry.file}`) fail(label, `pnpm-lock.yaml resolves it from ${found[0].from}, expected file:${FOLDER}/${entry.file}`);
      else if (!new RegExp(`integrity: sha512-[A-Za-z0-9+/=]+, tarball: file:${FOLDER}/${entry.file}\\}`).test(found[0].resolution)) fail(label, 'pnpm-lock.yaml records no sha512 integrity with the tarball of this file');
    }
    for (const candidate of packages) if (!PACKAGES.includes(candidate.name.slice(SCOPE.length))) fail(candidate.name, 'is resolved in pnpm-lock.yaml and is not one of the eight vendored packages');
    for (const problem of checkResolutions(lockText, [...entries.values()].map((entry) => entry.file))) problems.push(`pnpm-lock.yaml: ${problem}`);
  }
  const workspaceText = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
  for (const line of workspaceText.split('\n')) {
    if (line.includes(SCOPE) && !/^ {2}'@neburyx-kit\/[a-z-]+': file:\S+$/.test(line)) fail('pnpm-workspace.yaml', `a line names a kit package in a form this check does not read: ${line.trim().slice(0, 80)}`);
  }
  if (readFileSync(join(root, 'package.json'), 'utf8').includes(SCOPE)) fail('package.json', 'names a kit package; the only pin is the overrides of pnpm-workspace.yaml');
  for (const name of readdirSync(root).filter((entry) => entry.startsWith('.pnpmfile.'))) fail(name, 'exists and could redirect a package this check does not see');
  if (/^pnpmfile:|^globalPnpmfile:/m.test(workspaceText)) fail('pnpm-workspace.yaml', 'sets a pnpmfile, which could redirect a package this check does not see');
  for (const name of overrides.keys()) if (name.startsWith(SCOPE) && !PACKAGES.includes(name.slice(SCOPE.length))) fail(name, 'has an override and is not one of the eight vendored packages');
  for (const name of Object.keys(direct)) if (name.startsWith(SCOPE) && !DIRECT.includes(name.slice(SCOPE.length))) fail(name, 'is a dependency of tools/kit-artifacts and is not one of the six direct packages');
  return { problems, lines };
}

export function run(root, write, options = {}) {
  const { problems, lines } = verifyArtifacts(root, options);
  if (problems.length > 0) {
    for (const problem of problems) write(`kit artifacts: ${problem}\n`);
    return 1;
  }
  for (const line of lines) write(`kit artifacts: ${line}\n`);
  return 0;
}

const self = fileURLToPath(import.meta.url);
// compared by real path: a checkout reached through a link must still run the check, never skip it
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(self)) {
  process.exit(run(join(dirname(self), '..', '..'), (text) => process.stdout.write(text), { lockfile: process.argv.includes('--lockfile') }));
}
