import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest, readTarballFiles } from './tarball.mjs';
import { PACKAGES } from './verify.mjs';

export const ALLOWED = ['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0', '0BSD'];
/** The public-registry packages `graph-analysis` brings (graphology and what it pulls in), which the notices name. */
export const GRAPHOLOGY = ['graphology', 'graphology-communities-louvain', 'graphology-types', 'graphology-indices', 'graphology-utils', 'mnemonist', 'obliterator', 'pandemonium'];
const SCOPE = '@neburyx-kit/';
const FOLDER = 'vendor/neburyx-kit';

const idOf = (name, version) => `${name}@${version}`;

/** True when every alternative that a licence expression offers (OR) has all its parts (AND) in the allowed list; a listed exception is judged apart. */
export function isAllowed(expression) {
  const alternatives = expression.replace(/[()]/g, '').split(/\s+OR\s+/);
  return alternatives.some((alternative) => alternative.split(/\s+AND\s+/).every((part) => ALLOWED.includes(part.trim())));
}

export function parseExceptions(text) {
  const entries = [];
  const problems = [];
  for (const raw of text.split('\n')) {
    if (raw === '' || raw.startsWith('#')) continue;
    const fields = raw.split(' | ');
    const at = fields[0]?.lastIndexOf('@') ?? -1;
    const via = /^via (\S.*)$/.exec(fields[4] ?? '')?.[1];
    if (fields.length !== 5 || at < 1 || via === undefined || !/^approved .+, \d{4}-\d{2}-\d{2}$/.test(fields[2] ?? '') || (fields[3] ?? '') === '') {
      problems.push(`licence-exceptions.txt: a line is not "name@version | licence | approved <who>, <date> | reason | via <path>": ${raw.slice(0, 60)}`);
      continue;
    }
    entries.push({ name: fields[0].slice(0, at), version: fields[0].slice(at + 1), licence: fields[1], via });
  }
  return { entries, problems };
}

/** The packages of `pnpm -r licenses list --prod --json`, once each by name and version. */
export function packagesOf(tree) {
  const found = new Map();
  for (const [licence, list] of Object.entries(tree)) {
    for (const entry of list) for (const version of entry.versions) found.set(idOf(entry.name, version), { name: entry.name, version, licence });
  }
  return [...found.values()];
}

export function licenceProblems(packages, exceptions) {
  const problems = [];
  const listed = new Map(exceptions.map((entry) => [idOf(entry.name, entry.version), entry]));
  const present = new Set(packages.map((entry) => idOf(entry.name, entry.version)));
  for (const entry of packages) {
    const id = idOf(entry.name, entry.version);
    if (isAllowed(entry.licence)) continue;
    const exception = listed.get(id);
    if (exception === undefined) problems.push(`${id}: the licence ${entry.licence} is not allowed and has no listed exception`);
    else if (exception.licence !== entry.licence) problems.push(`${id}: the licence is ${entry.licence}, the listed exception says ${exception.licence}`);
  }
  for (const id of listed.keys()) if (!present.has(id)) problems.push(`${id}: a listed exception for a package that is not in the tree`);
  return problems;
}

/** Each dependency path (outermost first, joined by " > ") that reaches a package, from the lines of `pnpm why --parseable`. */
export function chainsOf(output, id) {
  return output.split('\n').map((line) => line.trim()).filter((line) => line !== '' && (line === id || line.endsWith(` > ${id}`)));
}

export function pathProblems(exceptions, chains) {
  const problems = [];
  const recorded = new Map();
  for (const entry of exceptions) {
    const id = idOf(entry.name, entry.version);
    recorded.set(id, [...(recorded.get(id) ?? []), `${entry.via} > ${id}`]);
  }
  for (const [id, allowed] of recorded) {
    const found = chains.get(id) ?? [];
    if (found.length === 0) problems.push(`${id}: no dependency path to it was found`);
    for (const chain of found) if (!allowed.includes(chain)) problems.push(`${id}: reached through ${chain}, which is not a recorded path`);
    for (const path of allowed) if (found.length > 0 && !found.includes(path)) problems.push(`${id}: the recorded path ${path} is no longer a path to it`);
  }
  return problems;
}

export function tarballProblems(root) {
  const problems = [];
  const listPath = join(root, FOLDER, 'checksums.txt');
  if (!existsSync(listPath)) return [`${FOLDER}/checksums.txt: missing`];
  for (const raw of readFileSync(listPath, 'utf8').split('\n')) {
    const match = /^[0-9a-f]{64} {2}(\S+) {2}(@neburyx-kit\/[a-z-]+@\S+) {2}\S+$/.exec(raw);
    if (match === null) continue;
    const [, file, id] = match;
    const path = join(root, FOLDER, file);
    if (!existsSync(path)) continue;
    const files = readTarballFiles(readFileSync(path));
    for (const name of ['package/LICENSE', 'package/NOTICE']) if (files?.get(name) === undefined) problems.push(`${id}: the tarball holds no ${name.slice('package/'.length)} file`);
    if (readManifest(files)?.license !== 'Apache-2.0') problems.push(`${id}: the tarball does not declare Apache-2.0`);
  }
  return problems;
}

/** The versions of the eight, from checksums.txt. */
export function libraryVersions(root) {
  const found = [];
  for (const raw of readFileSync(join(root, FOLDER, 'checksums.txt'), 'utf8').split('\n')) {
    const match = /^[0-9a-f]{64} {2}\S+ {2}(@neburyx-kit\/[a-z-]+)@(\S+) {2}(\S+)$/.exec(raw);
    if (match !== null) found.push({ name: match[1], version: match[2], licence: match[3] });
  }
  return found;
}

/** The lines `THIRD-PARTY-NOTICES.md` must hold: the eight libraries, the graphology packages, and every excepted package (a typeface is declared by its own section, so its licence name is not asked for). */
export function requiredNotices(libraries, packages, exceptions) {
  const required = libraries.map((entry) => ({ ...entry }));
  for (const name of GRAPHOLOGY) {
    const entry = packages.find((candidate) => candidate.name === name);
    if (entry !== undefined) required.push({ name, version: entry.version, licence: entry.licence });
  }
  const seen = new Set();
  for (const entry of exceptions) {
    if (seen.has(idOf(entry.name, entry.version))) continue;
    seen.add(idOf(entry.name, entry.version));
    required.push({ name: entry.name, version: entry.version, licence: entry.licence === 'OFL-1.1' ? undefined : entry.licence });
  }
  return required;
}

export function graphologyProblems(packages) {
  return GRAPHOLOGY.filter((name) => !packages.some((entry) => entry.name === name)).map((name) => `${name}: a package that graph-analysis brings is not in the production tree`);
}

export function noticesProblems(noticesText, noticeText, required) {
  const problems = [];
  const lines = noticesText.split('\n');
  for (const entry of required) {
    const found = lines.some((line) => (entry.licence === undefined ? line.includes(entry.name) && line.includes(entry.version) : line.includes(`\`${entry.name}\` ${entry.version}`) && line.includes(entry.licence)));
    if (!found) problems.push(`${idOf(entry.name, entry.version)}: THIRD-PARTY-NOTICES.md has no line that names it${entry.licence === undefined ? '' : ` with the licence ${entry.licence}`}`);
  }
  if (!noticeText.includes('THIRD-PARTY-NOTICES.md')) problems.push('NOTICE: does not point to THIRD-PARTY-NOTICES.md');
  if (!noticeText.includes('Neburyx Kit')) problems.push('NOTICE: does not carry the attribution of the Neburyx Kit libraries');
  return problems;
}

function pnpm(args, root) {
  const result = spawnSync('pnpm', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`pnpm ${args.join(' ')} failed: ${result.stderr.slice(0, 200)}`);
  return result.stdout;
}

export function run(root, write) {
  const parsed = parseExceptions(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'licence-exceptions.txt'), 'utf8'));
  const exceptions = parsed.entries;
  const packages = packagesOf(JSON.parse(pnpm(['-r', 'licenses', 'list', '--prod', '--json'], root)));
  const chains = new Map(exceptions.map((entry) => [idOf(entry.name, entry.version), chainsOf(pnpm(['-r', 'why', entry.name, '--prod', '--parseable'], root), idOf(entry.name, entry.version))]));
  const libraries = libraryVersions(root);
  const problems = [
    ...parsed.problems,
    ...(libraries.length === PACKAGES.length ? [] : [`${FOLDER}/checksums.txt: lists ${libraries.length} libraries, expected ${PACKAGES.length}`]),
    ...licenceProblems(packages, exceptions),
    ...graphologyProblems(packages),
    ...pathProblems(exceptions, chains),
    ...tarballProblems(root),
    ...noticesProblems(readFileSync(join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8'), readFileSync(join(root, 'NOTICE'), 'utf8'), requiredNotices(libraries, packages, exceptions)),
  ];
  if (problems.length > 0) {
    for (const problem of problems) write(`kit licences: ${problem}\n`);
    return 1;
  }
  write(`kit licences: ${packages.length} production packages checked\n`);
  write(`kit licences: listed exceptions: ${[...new Set(exceptions.map((entry) => `${idOf(entry.name, entry.version)} (${entry.licence})`))].join(', ')}\n`);
  write(`kit licences: brought by graph-analysis: ${GRAPHOLOGY.map((name) => idOf(name, packages.find((entry) => entry.name === name)?.version ?? '?')).join(', ')}\n`);
  write(`kit licences: ${libraries.length} vendored libraries hold LICENSE and NOTICE and declare Apache-2.0; the notices name them\n`);
  return 0;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(self)) {
  process.exit(run(join(dirname(self), '..', '..'), (text) => process.stdout.write(text)));
}
