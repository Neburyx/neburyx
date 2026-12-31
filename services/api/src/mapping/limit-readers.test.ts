import { readdirSync, readFileSync } from 'node:fs';
import { adminLimitKeys } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';

/**
 * A saved limit is in force only where a source comes from a person's view, or from the resolver: a read of one from the configured model would not see a save. Every file that reads a field a save may change is judged here, with how
 * many reads it has, so that a new one fails until it is judged.
 */
const READERS: Readonly<Record<string, readonly [reads: number, source: string]>> = {
  'mapping/limits.ts': [5, 'the resolver'],
  'mapping/build.ts': [4, 'file validation'],
  'init/bare-source.ts': [2, 'the bare source of init'],
  'gate/assemble.ts': [8, 'turns a source into the gate’s budgets: the file’s at start, the resolver’s for a read'],
  'gate/execute.ts': [5, 'the budgets of the read, resolved by the gate'],
  'gate/source-view.ts': [2, 'the warning threshold of a view before anything is saved'],
  'gate/hops.ts': [1, 'the budgets of the read'],
  'gate/validate.ts': [7, 'the budgets of the read'],
  'sources/executor.ts': [5, 'the budgets the gate hands the read'],
  'sources/credentials.ts': [2, 'the driver settings at start, replaced by those of each read'],
  'sources/write-probe.ts': [6, 'the operator’s command, which the file bounds'],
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
  'ask/ask-runner.ts': [3, 'view, and the file’s page, above which a number asked for is refused as before'],
  'edges/edge-reader.ts': [2, 'view'],
  'search/search-service.ts': [6, 'view'],
  'registry/summary.ts': [2, 'view'],
  'source-test/check.ts': [1, 'a system listing, whose page the file bounds'],
  'investigations/investigation-service.ts': [1, 'only where no access answers the page in force'],
};

const KEYS = [...adminLimitKeys, 'defaultPage'].join('|');
const READ = new RegExp(`\\bbudgets\\??\\.(?:${KEYS})\\b|\\bbudgets\\[`, 'g');
const root = new URL('../', import.meta.url);

function reads(): Readonly<Record<string, number>> {
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.startsWith('testing/'));
  return Object.fromEntries(
    files.flatMap((name) => {
      const code = readFileSync(new URL(name, root), 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
      const count = code.match(READ)?.length ?? 0;
      return count === 0 ? [] : [[name, count]];
    }),
  );
}

describe('the readers of a limit a save may change', () => {
  it('are each judged here, with the number of their reads', () => {
    expect(reads()).toEqual(Object.fromEntries(Object.entries(READERS).map(([file, [count]]) => [file, count])));
  });
});
