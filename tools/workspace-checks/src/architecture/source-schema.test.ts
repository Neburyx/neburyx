import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { checkSourceSchema, SOURCE_SCHEMA_SCAN_ROOTS } from './source-schema.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const check = (text: string, path = 'services/api/src/graph/a.ts') => checkSourceSchema([{ path, text }]);

describe('a statement that shapes the schema of a source', () => {
  it.each([
    ['CREATE INDEX n_size FOR (n:N) ON (n.size)', 'CREATE INDEX or CONSTRAINT'],
    ['create range index IF NOT EXISTS for (n:N) on (n.x)', 'CREATE INDEX or CONSTRAINT'],
    ['CREATE CONSTRAINT c FOR (n:N) REQUIRE n.id IS UNIQUE', 'CREATE INDEX or CONSTRAINT'],
    ['CREATE FULLTEXT INDEX f FOR (n:N) ON EACH [n.t]', 'CREATE INDEX or CONSTRAINT'],
    ['DROP INDEX n_size IF EXISTS', 'DROP INDEX or CONSTRAINT'],
    ['drop\n  constraint c', 'DROP INDEX or CONSTRAINT'],
    ['ALTER INDEX n_size SET OPTIONS {}', 'ALTER INDEX or CONSTRAINT'],
  ])('is reported: %s', (text, label) => {
    expect(check(`const q = \`${text}\`;`)).toMatchObject([{ rule: 'source-schema', file: 'services/api/src/graph/a.ts', line: 1, specifier: label }]);
  });

  it('is reported with its line', () => {
    expect(check('const a = 1;\n\nawait s.run("CREATE INDEX i FOR (n:N) ON (n.p)");')).toMatchObject([{ line: 3 }]);
  });
});

describe('what is not a change of the schema of a source', () => {
  it.each(['SHOW INDEXES', 'MATCH (n:N) RETURN n', 'CREATE (n:N)', 'the index of the page', 'a constraint of the budget'])('is not reported: %s', (text) => {
    expect(check(`const q = '${text}';`)).toEqual([]);
  });

  it('is not reported in a test file, the test support folder or a SQL file', () => {
    expect(check('CREATE INDEX i FOR (n:N) ON (n.p)', 'services/api/src/graph/a.test.ts')).toEqual([]);
    expect(check('CREATE INDEX i FOR (n:N) ON (n.p)', 'services/api/src/testing/benchmark/fixture.ts')).toEqual([]);
    expect(check('CREATE INDEX i ON t (c)', 'services/api/migrations/0001.sql')).toEqual([]);
  });
});

describe('the repository', () => {
  it('has no code that creates, changes or drops an index or a constraint of a source', () => {
    const files = loadTree(repoRoot, { include: SOURCE_SCHEMA_SCAN_ROOTS });
    expect(files.length).toBeGreaterThan(100);
    expect(formatViolations(checkSourceSchema(files))).toBe('');
  });
});
