import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCOPE = '@neburyx-kit/';
const FOLDER = 'vendor/neburyx-kit';
const KINDS = ['dependencies', 'devDependencies', 'optionalDependencies'];

const unquote = (text) => (text.startsWith("'") && text.endsWith("'") ? text.slice(1, -1) : text);
const withoutPeers = (version) => {
  const at = version.indexOf('(');
  return at === -1 ? version : version.slice(0, at);
};

/**
 * Reads the parts of a pnpm lockfile (version 9) that say where each package comes from: for every importer, its direct dependencies with their specifier and version, and for every snapshot, its dependencies.
 * Plain Node with no dependency, as the rest of this tool: it runs before anything is installed.
 */
export function parseLockfile(text) {
  const importers = new Map();
  const snapshots = new Map();
  let section = '';
  let current;
  let kind = '';
  let name = '';
  for (const line of text.split(/\r?\n/)) {
    if (/^\S.*:$/.test(line)) {
      section = line.slice(0, -1);
      current = undefined;
      continue;
    }
    if (section !== 'importers' && section !== 'snapshots') continue;
    const key = /^ {2}(\S.*?):(?: \{\})?$/.exec(line);
    if (key !== null) {
      kind = '';
      if (section === 'importers') {
        current = { dependencies: new Map(), devDependencies: new Map(), optionalDependencies: new Map() };
        importers.set(unquote(key[1]), current);
      } else {
        current = { dependencies: new Map(), optionalDependencies: new Map() };
        snapshots.set(unquote(key[1]), current);
      }
      continue;
    }
    if (current === undefined) continue;
    const heading = /^ {4}(dependencies|devDependencies|optionalDependencies):$/.exec(line);
    if (heading !== null) {
      kind = heading[1];
      continue;
    }
    if (/^ {4}\S/.test(line)) kind = '';
    if (kind === '' || current[kind] === undefined) continue;
    if (section === 'importers') {
      const dependency = /^ {6}(\S.*?):$/.exec(line);
      const field = /^ {8}(specifier|version): (.+)$/.exec(line);
      if (dependency !== null) {
        name = unquote(dependency[1]);
        current[kind].set(name, { specifier: '', version: '' });
      } else if (field !== null && current[kind].has(name)) current[kind].get(name)[field[1]] = unquote(field[2]);
    } else {
      const dependency = /^ {6}(\S.*?): (.+)$/.exec(line);
      if (dependency !== null) current[kind].set(unquote(dependency[1]), { specifier: '', version: unquote(dependency[2]) });
    }
  }
  return { importers, snapshots };
}

const fileOf = (version) => {
  const match = new RegExp(`^file:${FOLDER}/([^/()]+\\.tgz)$`).exec(withoutPeers(version));
  return match === null ? undefined : match[1];
};

/**
 * Follows every importer and every snapshot of the lockfile and returns what is wrong with the kit packages they resolve: each one must resolve to a `file:` tarball under `vendor/neburyx-kit/` that is listed in `checksums.txt` (`listedFiles`), and an importer's specifier must name the same file. A registry version, a git address, a URL, a link or an unlisted file is named with the importer or snapshot that holds it.
 */
export function checkResolutions(lockText, listedFiles) {
  const { importers, snapshots } = parseLockfile(lockText);
  const problems = [];
  const listed = new Set(listedFiles);
  const check = (where, name, specifier, version) => {
    const file = fileOf(version);
    if (file === undefined) problems.push(`${where}: ${name} resolves to ${version}, expected a vendored file: tarball under ${FOLDER}/`);
    else if (!listed.has(file)) problems.push(`${where}: ${name} resolves to ${file}, which has no line in checksums.txt`);
    else if (specifier !== undefined && !(specifier.startsWith('file:') && specifier.endsWith(`${FOLDER}/${file}`))) problems.push(`${where}: ${name} has the specifier ${specifier}, expected one that names ${FOLDER}/${file}`);
  };
  for (const [path, importer] of importers) {
    for (const kind of KINDS) for (const [name, entry] of importer[kind]) if (name.startsWith(SCOPE)) check(`importer ${path}`, name, entry.specifier, entry.version);
  }
  for (const [key, snapshot] of snapshots) {
    const own = /^(@neburyx-kit\/[^@]+)@(.+)$/.exec(key);
    if (own !== null) check(`snapshot ${key.slice(0, 80)}`, own[1], undefined, own[2]);
    for (const kind of ['dependencies', 'optionalDependencies']) for (const [name, entry] of snapshot[kind]) if (name.startsWith(SCOPE)) check(`snapshot ${key.slice(0, 80)}`, name, undefined, entry.version);
  }
  return problems;
}

/**
 * The kit packages a production install of one importer reaches, as name and vendored file: its dependencies and optional dependencies (never its development dependencies), the importers it links to, and every snapshot below them.
 */
export function kitClosure(lockText, importerPath) {
  const { importers, snapshots } = parseLockfile(lockText);
  const found = new Map();
  const seen = new Set();
  const visitPackage = (name, version) => {
    const alias = /^(@[^/@]+\/[^@]+|[^@:/()]+)@(.+)$/.exec(version);
    if (alias !== null) return visitPackage(alias[1], alias[2]);
    if (name.startsWith(SCOPE)) found.set(name, fileOf(version) ?? version);
    const key = `${name}@${version}`;
    if (seen.has(key)) return;
    seen.add(key);
    const snapshot = snapshots.get(key);
    if (snapshot === undefined) return;
    for (const kind of ['dependencies', 'optionalDependencies']) for (const [child, entry] of snapshot[kind]) visitPackage(child, entry.version);
  };
  const visitImporter = (path) => {
    if (seen.has(`importer ${path}`)) return;
    seen.add(`importer ${path}`);
    const importer = importers.get(path);
    if (importer === undefined) return;
    for (const kind of ['dependencies', 'optionalDependencies']) {
      for (const [name, entry] of importer[kind]) {
        if (entry.version.startsWith('link:')) visitImporter(posix.normalize(posix.join(path, entry.version.slice('link:'.length))));
        else visitPackage(name, entry.version);
      }
    }
  };
  visitImporter(importerPath);
  return found;
}

/** Runs the resolution check on the lockfile and the vendored list of a checkout; returns the problems. */
export function checkCheckout(root) {
  const lockPath = join(root, 'pnpm-lock.yaml');
  const listPath = join(root, FOLDER, 'checksums.txt');
  if (!existsSync(lockPath) || !existsSync(listPath)) return ['pnpm-lock.yaml or vendor/neburyx-kit/checksums.txt is missing'];
  const files = readFileSync(listPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => /^[0-9a-f]{64} {2}(\S+) /.exec(line)?.[1])
    .filter((file) => file !== undefined);
  return checkResolutions(readFileSync(lockPath, 'utf8'), files);
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(self)) {
  const problems = checkCheckout(join(dirname(self), '..', '..'));
  for (const problem of problems) process.stdout.write(`kit resolutions: ${problem}\n`);
  process.exit(problems.length === 0 ? 0 : 1);
}
