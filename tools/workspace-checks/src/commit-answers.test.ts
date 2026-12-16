import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

const sourceFolders = ['services/api/src', ...readdirSync(join(root, 'ee'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => `ee/${entry.name}/src`)];

const filesOf = (folder: string): readonly string[] => {
  try {
    return readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.split('/').includes('testing'))
      .map((name) => join(root, folder, name));
  } catch {
    return [];
  }
};

/** A string of SQL that commits (any case, after comments, with whatever clauses follow), sent by a call (across lines, or one arm of a choice) or kept in a constant. */
const COMMIT_SENT = /(?:\b(?:query|statement|execute)\b[^;]{0,120}?|\bconst\s+\w+(?::[^=;]+)?\s*=\s*)(['"`])\s*(?:(?:\/\*[\s\S]*?\*\/|--[^\n]*\n)\s*)*(?:commit|end)(?=\1|[\s;])[^'"`]*?\1/giu;

/** The lines that send their own COMMIT, each with the line that checks its answer when that is another one. */
const READ_HERE: Readonly<Record<string, readonly string[]>> = {
  'ee/ask/src/agent-run/pg-run-store.ts': [
    "if (!held.committed((await client.query('COMMIT')).command)) throw new AgentRunStoreError();",
    "if (!held.committed((await client.query('COMMIT')).command)) throw new AgentRunStoreError();",
  ],
  'ee/ask/src/agent-run/saved-list-store.ts': ["if (!held.committed((await client.query('COMMIT', [])).command)) throw new SavedListStoreError();"],
  'ee/audit/src/sealer.ts': ["const ended = await client.query('COMMIT');", "if (ended.command !== 'COMMIT') {"],
  'ee/evidence/src/local-store.ts': ["const { command } = await client.query('COMMIT');", 'if (held.committed(command)) return record;'],
  'ee/evidence/src/purge.ts': ["const ended = await client.query('COMMIT');", "if (ended.command !== 'COMMIT') throw new Error('the evidence pack purge was not committed');"],
  'services/api/src/jobs/runner.ts': ["const ended = await client.query('COMMIT');", "if (ended.command !== 'COMMIT') throw new Error('the job was not queued');"],
  'services/api/src/patterns/pattern-events.ts': ["const committed = await client.query('COMMIT');", "if (committed.command !== 'COMMIT') throw new AppError('INTERNAL_ERROR');"],
};

/** The line of each COMMIT the source sends; where that line keeps the answer for later, the next line of code too. */
const sentIn = (source: string): readonly string[] =>
  [...source.matchAll(COMMIT_SENT)].flatMap((found) => {
    const end = found.index + found[0].length;
    const [rest = '', ...after] = source.slice(end).split('\n');
    const line = `${source.slice(source.lastIndexOf('\n', end) + 1, end)}${rest}`.trim();
    const next = after.map((each) => each.trim()).find((each) => each !== '' && !each.startsWith('//'));
    return line.startsWith('const ') && line.includes('await') && next !== undefined ? [line, next] : [line];
  });

describe('the answer of a COMMIT', () => {
  it.each([
    "await client.query('COMMIT');",
    'await client.query("commit;");',
    'await client.query(`COMMIT TRANSACTION`);',
    "await client.query('COMMIT WORK AND NO CHAIN');",
    "await client.query('/* end */ COMMIT');",
    'await client.query(`\n  -- the change is complete\n  COMMIT\n`);',
    "await client.query('END');",
    "await client.query(\n  'COMMIT',\n);",
    "const ended = await client.query('COMMIT');",
    "await client.query(kept ? 'COMMIT' : 'ROLLBACK');",
    "await client.query(result === undefined ? 'ROLLBACK' : 'COMMIT');",
    "await statement(client, 'COMMIT', []);",
    "await client.query<Row>('COMMIT');",
    "const FINISH = 'COMMIT';",
  ])('is looked for in %j', (source) => {
    expect(sentIn(source)).not.toEqual([]);
  });

  it.each(["await client.query('BEGIN');", "if (answer.command !== 'COMMIT') throw error;", "await client.query('UPDATE runs SET committed = true');", "options.failOn === 'commit';"])('is not seen in %j', (source) => {
    expect(sentIn(source)).toEqual([]);
  });

  it('is read everywhere: a COMMIT is sent by the shared helper, or by a line listed here that reads the answer', () => {
    const files = sourceFolders.flatMap(filesOf);
    expect(files.length).toBeGreaterThan(100);
    const sent = Object.fromEntries(files.map((file) => [relative(root, file), sentIn(readFileSync(file, 'utf8'))] as const).filter(([, lines]) => lines.length > 0));
    expect(sent).toEqual(READ_HERE);
  });
});
