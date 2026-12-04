// Run inside the built image by the image test: `node --experimental-import-meta-resolve /smoke/library-smoke.mjs`, the script mounted read-only,
// with no network, no key and no database. It loads what the entry script loads, resolves the kit packages the deployed code names, and runs one
// synthetic, cited sentence through the production check wiring after a check has measured over the threshold, so that the runner uses its worker.
import { readdirSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import workerThreads from 'node:worker_threads';

const APP = '/app';
const workerUrls = [];
const RealWorker = workerThreads.Worker;
workerThreads.Worker = class extends RealWorker {
  constructor(url, options) {
    workerUrls.push(String(url));
    super(url, options);
  }
};
syncBuiltinESMExports();

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const underApp = (path) => path === APP || path.startsWith(`${APP}/`);
const result = { loaded: [], resolved: {}, worker: undefined, check: undefined };

const entry = await import(pathToFileURL(`${APP}/ee/ask/dist/index.js`).href);
if (typeof entry.createEnterpriseExtension !== 'function') fail('the entry module has no createEnterpriseExtension');
result.loaded.push('ee/ask/dist/index.js');

const assistant = await import(pathToFileURL(`${APP}/ee/ask/dist/assistant/view-answer.js`).href);
if (typeof assistant.createViewAnswer !== 'function') fail('the assistant module has no createViewAnswer');
result.loaded.push('ee/ask/dist/assistant/view-answer.js');

const versionNear = (file) => {
  let folder = dirname(file);
  while (folder !== dirname(folder)) {
    try {
      const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
      if (manifest.name?.startsWith('@neburyx-kit/')) return manifest.version;
    } catch {
      // not a package folder; keep going up
    }
    folder = dirname(folder);
  }
  return undefined;
};

// every installed package that names kit packages (the two application manifests, the deployed workspace packages and the kit packages themselves): each name is resolved from that package's real folder
const manifests = ['/app/package.json', '/app/ee/ask/package.json'];
for (const root of ['/app/node_modules', '/app/ee/ask/node_modules']) {
  for (const entry of readdirSync(root, { recursive: true })) {
    const parts = String(entry).split(sep);
    const isPackageManifest = parts.at(-1) === 'package.json' && (parts.at(-3) === 'node_modules' || (parts.at(-4) === 'node_modules' && parts.at(-3)?.startsWith('@')));
    if (isPackageManifest) manifests.push(join(root, String(entry)));
  }
}
for (const importer of manifests) {
  const manifest = JSON.parse(readFileSync(importer, 'utf8'));
  for (const name of Object.keys(manifest.dependencies ?? {}).filter((entry) => entry.startsWith('@neburyx-kit/'))) {
    const file = fileURLToPath(import.meta.resolve(name, pathToFileURL(importer).href));
    if (!underApp(file)) fail(`${name} resolves outside ${APP} from ${importer}: ${file}`);
    await import(pathToFileURL(file).href);
    result.resolved[`${importer} ${name}`] = { file, version: versionNear(file) };
  }
}

const libraryUrl = import.meta.resolve('@neburyx-kit/grounded-answers', pathToFileURL(`${APP}/ee/ask/package.json`).href);
const library = await import(libraryUrl);
const judge = await import(pathToFileURL(`${APP}/ee/ask/dist/case-summary/judge.js`).href);
if (typeof library.createCheckRunner !== 'function' || judge.judgeCheck === undefined) fail('the production wiring is not in the deployed code');

let now = 0;
const runner = library.createCheckRunner({ clock: () => (now += 1000) });
const input = {
  sentences: [{ text: 'The record lists one item.', cites: ['k1'] }],
  text: { text: 'k1: one item', keys: new Map([['k1', {}]]), lines: new Map([['k1', 'one item']]), inexactCounts: [], unknownCountKeys: new Set() },
  tableRows: false,
};
const limits = { timeoutMs: 10_000 };
const first = await runner.run(judge.judgeCheck, input, limits);
const before = workerUrls.length;
const second = await runner.run(judge.judgeCheck, input, limits);
if (first.status !== 'done') fail(`the first run was ${first.status}`);
if (second.status !== 'done') fail(`the second run was ${second.status}: ${second.reason ?? 'no reason'}${'value' in second ? ', with a value' : ', with no value'}`);
const kept = second.value.kept;
if (kept.length !== 1 || kept[0].text !== 'The record lists one item.' || kept[0].cites.join() !== 'k1') fail('the sentence or its citation was not kept');
if (before !== 0 || workerUrls.length !== 1) fail(`expected the second run, and only it, to construct one worker, saw ${workerUrls.length - before}`);
const workerFile = fileURLToPath(workerUrls[0]);
const expected = fileURLToPath(new URL('./check-worker.js', libraryUrl));
if (!underApp(workerFile) || workerFile !== expected) fail(`the worker is ${workerFile}, expected ${expected}`);
result.worker = workerFile;
result.check = { first: first.status, second: second.status, kept: kept.length };
console.log(JSON.stringify(result));
