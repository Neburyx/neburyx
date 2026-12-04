// Run inside the built image by the image test: `node --experimental-import-meta-resolve /smoke/library-smoke.mjs`, the script mounted read-only,
// with no network, no key and no database. It loads what the entry script loads, resolves the kit packages the deployed code names, and runs one
// synthetic, cited sentence through the production check wiring after a check has measured over the threshold, so that the runner uses its worker.
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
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

for (const importer of ['/app/package.json', '/app/ee/ask/package.json']) {
  const names = Object.keys(JSON.parse(readFileSync(importer, 'utf8')).dependencies ?? {}).filter((name) => name.startsWith('@neburyx-kit/'));
  for (const name of names) {
    const file = fileURLToPath(import.meta.resolve(name, pathToFileURL(importer).href));
    if (!underApp(file)) fail(`${name} resolves outside ${APP}: ${file}`);
    await import(pathToFileURL(file).href);
    result.resolved[`${importer} ${name}`] = file;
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
