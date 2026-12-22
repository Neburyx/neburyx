import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { checkPatternEvents, PATTERN_EVENT_SCAN_ROOTS } from './pattern-events.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const check = (text: string, path = 'services/api/src/patterns/a.ts') => checkPatternEvents([{ path, text }]);

describe('a statement that changes or removes a pattern event', () => {
  it.each([
    ['UPDATE pattern_events SET pattern_version = 2', 'UPDATE pattern_events'],
    ['update  public.pattern_events set x = 1', 'UPDATE pattern_events'],
    ['UPDATE ONLY "pattern_events" SET x = 1', 'UPDATE pattern_events'],
    ['DELETE FROM pattern_events WHERE id = $1', 'DELETE FROM pattern_events'],
    ['delete\n  from "public"."pattern_events"', 'DELETE FROM pattern_events'],
    ['TRUNCATE pattern_events', 'TRUNCATE pattern_events'],
    ['truncate table public.pattern_events', 'TRUNCATE pattern_events'],
  ])('is reported: %s', (text, label) => {
    expect(check(`const q = \`${text}\`;`)).toMatchObject([{ rule: 'pattern-events', file: 'services/api/src/patterns/a.ts', line: 1, specifier: label }]);
  });

  it('is reported with its line', () => {
    expect(check('const a = 1;\n\nawait c.query("DELETE FROM pattern_events");')).toMatchObject([{ line: 3 }]);
  });
});

describe('the delete of the retention', () => {
  const PURGE = 'services/api/migrations/0040-audit-retention.sql';
  const DELETE = 'DELETE FROM public.pattern_events AS events WHERE true;';

  const inFunction = (statements: string): string => `CREATE FUNCTION public.audit_purge_pattern_events(days integer) RETURNS bigint LANGUAGE plpgsql AS $$\nBEGIN\n${statements}\nEND\n$$;`;

  it('is permitted once, inside the body of that function', () => {
    expect(check(inFunction(DELETE), PURGE)).toEqual([]);
    expect(check(inFunction(`${DELETE}\n${DELETE}`), PURGE)).toMatchObject([{ line: 4 }]);
  });

  it('is reported when it stands before the function, after it, or in a file without it', () => {
    expect(check(`${DELETE}\n${inFunction('')}`, PURGE)).toMatchObject([{ line: 1 }]);
    expect(check(`${inFunction('')}\n${DELETE}`, PURGE)).toHaveLength(1);
    expect(check(DELETE, PURGE)).toHaveLength(1);
    expect(check(`CREATE FUNCTION public.other() RETURNS void LANGUAGE sql AS $$ ${DELETE} $$;`, PURGE)).toHaveLength(1);
  });

  it('is reported anywhere else, and no other statement is permitted there', () => {
    expect(check(DELETE, 'services/api/migrations/0041-next.sql')).toMatchObject([{ specifier: 'DELETE FROM pattern_events' }]);
    expect(check('TRUNCATE pattern_events;\nUPDATE pattern_events SET pattern_version = 2;', PURGE)).toHaveLength(2);
  });
});

describe('what is not a change of a pattern event', () => {
  it.each([
    'INSERT INTO pattern_events (id) VALUES ($1)',
    'SELECT id FROM pattern_events WHERE pattern_id = $1',
    'UPDATE saved_patterns SET name = $1',
    'DELETE FROM pattern_events_archive',
    'UPDATE other_pattern_events SET x = 1',
  ])('is not reported: %s', (text) => {
    expect(check(`const q = '${text}';`)).toEqual([]);
  });

  it('is not reported in a test file or in the test support folder, which prove the table refuses it', () => {
    expect(check('UPDATE pattern_events SET x = 1', 'services/api/src/patterns/a.integration.test.ts')).toEqual([]);
    expect(check('UPDATE pattern_events SET x = 1', 'services/api/src/testing/rig.ts')).toEqual([]);
  });
});

describe('the repository', () => {
  it('has no code that updates, deletes or truncates a pattern event', () => {
    const files = loadTree(repoRoot, { include: PATTERN_EVENT_SCAN_ROOTS });
    expect(files.length).toBeGreaterThan(100);
    const migrations = loadTree(repoRoot, { include: ['services/api/migrations', 'ee/migrations'], files: /\.sql$/ });
    expect(migrations.map((file) => file.path)).toContain('services/api/migrations/0040-audit-retention.sql');
    expect(formatViolations(checkPatternEvents([...files, ...migrations]))).toBe('');
  });
});

describe('the documentation of the check', () => {
  it('names the check, the files it scans and the statements it refuses', () => {
    const text = readFileSync(join(repoRoot, 'docs/architecture-checks.md'), 'utf8');
    const section = text.slice(text.indexOf('## Pattern events'));
    expect(section).toContain('tools/workspace-checks/src/architecture/pattern-events.ts');
    for (const word of ['`UPDATE`', '`DELETE FROM`', '`TRUNCATE`', '`services/`']) expect(section).toContain(word);
    expect(text).toContain('A fifth, [pattern events](#pattern-events)');
  });
});
