import { readdirSync, readFileSync } from 'node:fs';
import { adminLimitKeys } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';

/**
 * A saved limit is in force only where a source comes from a person's view, or from the resolver: a read of one from the configured model would not see a save. Every file that reads a field a save may change is judged here, with how
 * many reads it has, so that a new one fails until it is judged.
 */
const READERS: Readonly<Record<string, readonly [reads: number, source: string]>> = {
  'mapping/limits.ts': [8, 'the resolver'],
  'mapping/build.ts': [7, 'file validation'],
  'init/bare-source.ts': [3, 'the bare source of init'],
  'gate/assemble.ts': [9, 'turns a source into the gate’s budgets: the file’s at start, the resolver’s for a read'],
  'gate/execute.ts': [7, 'the budgets of the read, resolved by the gate'],
  'gate/source-view.ts': [2, 'the warning threshold of a view before anything is saved'],
  'gate/hops.ts': [1, 'the budgets of the read'],
  'gate/validate.ts': [8, 'the budgets of the read'],
  'sources/executor.ts': [10, 'the budgets the gate hands the read'],
  'sources/credentials.ts': [2, 'the driver settings at start, replaced by those of each read'],
  'sources/write-probe.ts': [6, 'the operator’s command, which the file bounds'],
  'mapping/reload.ts': [2, 'whether the file’s limits changed, which an extension applies only after a restart'],
  'patterns/preview.ts': [1, 'view; the threshold of the preview stays the file’s'],
  'ee/ask/src/index.ts': [3, 'the file’s limits its folder is checked against at start'],
  'ee/ask/src/folder/load.ts': [6, 'the check of the folder against the file’s limits at start'],
  'start.ts': [3, 'what an extension’s files are checked against at start'],
  'graph/degree-preview-service.ts': [3, 'view'],
  'graph/derived-neighbors-service.ts': [1, 'view'],
  'graph/expand-service.ts': [2, 'view'],
  'graph/paths-service.ts': [4, 'view'],
  'graph/read-refs-service.ts': [3, 'view'],
  'graph/template-run-service.ts': [5, 'view'],
  'patterns/validate.ts': [2, 'view, or file validation'],
  'patterns/run-service.ts': [3, 'view'],
  'investigations/source-access.ts': [1, 'view'],
  'ask/ask-runner.ts': [5, 'view, and the file’s page, above which a number asked for is refused as before'],
  'edges/edge-reader.ts': [2, 'view'],
  'search/search-service.ts': [6, 'view'],
  'registry/summary.ts': [2, 'view'],
  'source-test/check.ts': [1, 'a system listing, whose page the file bounds'],
  'investigations/investigation-service.ts': [1, 'only where no access answers the page in force'],
};

const KEYS = [...adminLimitKeys, 'defaultPage'].join('|');
// a field read by name, and the whole set of limits taken by destructuring or handed on
const READ = new RegExp(`\\bbudgets\\??\\.(?:${KEYS})\\b|\\bbudgets\\[|\\.budgets\\b(?!\\??\\.|\\[)`, 'g');
const root = new URL('../', import.meta.url);
const extensions = new URL('../../../../ee/', import.meta.url);

function readsUnder(base: URL, prefix: string): [string, number][] {
  const files = (readdirSync(base, { recursive: true }) as string[]).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') && !/(^|\/)(testing|node_modules|dist)\//.test(name));
  return files.flatMap((name) => {
    const code = readFileSync(new URL(name, base), 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
    const count = code.match(READ)?.length ?? 0;
    return count === 0 ? [] : [[`${prefix}${name}`, count]];
  });
}

const reads = (): Readonly<Record<string, number>> => Object.fromEntries([...readsUnder(root, ''), ...readsUnder(extensions, 'ee/')]);

describe('the readers of a limit a save may change', () => {
  it('are each judged here, with the number of their reads', () => {
    expect(reads()).toEqual(Object.fromEntries(Object.entries(READERS).map(([file, [count]]) => [file, count])));
  });
});
