import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { keptAcrossDecisions } from './cache-register.js';
import { STORED_RESULTS_REGISTER } from './stored-results-register.js';
import { checkStoredResults, MIGRATION_ROOTS, STORED_RESULTS_SCAN_ROOTS, tablesOf, type StoredResultsInput, type StoredResultsRegister, type StoreRow, type TestRef } from './stored-results.js';
import { loadTree, type SourceFile } from './tree.js';
import { formatViolations } from './violations.js';

const real = (): StoredResultsInput => ({ files: loadTree(repoRoot, { include: STORED_RESULTS_SCAN_ROOTS }), migrations: loadTree(repoRoot, { include: MIGRATION_ROOTS, files: /\.sql$/ }), caches: keptAcrossDecisions() });
let loaded: StoredResultsInput | undefined;
const tree = (): StoredResultsInput => (loaded ??= real());

describe('the repository', () => {
  it('has a row for every stored result, and every module that takes one out calls its check', () => {
    expect(formatViolations(checkStoredResults(tree(), STORED_RESULTS_REGISTER))).toBe('');
  });
});

const file = (path: string, ...lines: readonly string[]): SourceFile => ({ path, text: lines.join('\n') });

const ACCESS: TestRef = { file: 'services/api/src/widgets.test.ts', title: 'refuses once the grant is removed' };
const RULE: TestRef = { file: 'services/api/src/widgets.test.ts', title: 'refuses once a type is restricted' };
const HELD: TestRef = { file: 'apps/web/src/held.test.ts', title: 'keeps only what is listed' };

const ROW: StoreRow = { holds: 'widgets', reads: ['readWidget'], home: ['services/api/src/store.ts'], callers: { 'services/api/src/route.ts': { checks: ['requireView'] } }, access: ACCESS, restrictedTypes: RULE };

const REGISTER: StoredResultsRegister = {
  tables: { widgets: { stores: ['widgets'] }, widget_runs: { diagnostic: ['services/api/src/runs.ts'] } },
  signers: { 'services/api/src/token.ts': { stores: ['widgets'] } },
  caches: { 'services/api/src/cache.ts held': { stores: ['widgets'] } },
  stores: { widgets: ROW },
  webStorage: { 'apps/web/src/keep.ts': 'an id' },
  webHeld: HELD,
  recordedWrites: { file: 'services/api/src/guard.ts', writes: ['recordCheck'], condition: 'heldAsRecorded' },
  auditRebuild: { file: 'ee/ask/src/rebuild.ts', selects: ['detail'], members: { row: ['detail'], detail: ['run'], parsed: ['runId'] } },
};

const FILES: readonly SourceFile[] = [
  file('services/api/src/store.ts', 'export const readWidget = () => 1;'),
  file('services/api/src/route.ts', 'export async function route(deps) { await requireView(); return deps.store.readWidget(1); }'),
  file('services/api/src/runs.ts', 'export const read = (db) => db.query(`SELECT id FROM widget_runs WHERE id = $1`);'),
  file('services/api/src/token.ts', 'export const sealed = (context) => context.signText(\'x\');'),
  file('services/api/src/widgets.test.ts', `it('${ACCESS.title}', () => {});`, `it.each([1])('${RULE.title}', () => {});`, "it.skip('is not run', () => {});"),
  file('apps/web/src/held.test.ts', `it('${HELD.title}', () => {});`),
  file('services/api/src/guard.ts', 'export const guarded = (store) => ({ recordCheck: (check) => store.recordCheck(check, heldAsRecorded(check.sourceId)) });'),
  file('apps/web/src/keep.ts', 'export const keep = (storage) => storage.setItem(\'a\', \'b\');'),
  file('ee/ask/src/rebuild.ts', "export async function read(client, schema) { const rows = await client.query('SELECT detail FROM audit_events'); for (const row of rows) { const detail = row['detail']; const parsed = schema.parse((detail as { run: unknown }).run); use(parsed.runId); } }"),
];

const MIGRATIONS = [file('services/api/migrations/0001.sql', 'CREATE TABLE widgets (id text);', 'CREATE TABLE IF NOT EXISTS widget_runs (id text);', '-- CREATE TABLE commented (id text);')];

const INPUT: StoredResultsInput = { files: FILES, migrations: MIGRATIONS, caches: ['services/api/src/cache.ts held'] };

const found = (input: Partial<StoredResultsInput> = {}, register: Partial<StoredResultsRegister> = {}): string[] => checkStoredResults({ ...INPUT, ...input }, { ...REGISTER, ...register }).map((each) => `${each.file} | ${each.specifier} | ${each.reason}`);
const withFile = (path: string, ...lines: readonly string[]): { files: SourceFile[] } => ({ files: [...FILES.filter((each) => each.path !== path), file(path, ...lines)] });
const widgets = (row: Partial<StoreRow>): Partial<StoredResultsRegister> => ({ stores: { widgets: { ...ROW, ...row } } });

describe('canaries: each thing the register promises fails when it is not so', () => {
  it('passes on a tree that has a row for everything', () => {
    expect(found()).toEqual([]);
  });

  it('a table, a signer, a lasting collection or a browser storage with no row', () => {
    expect(found({ migrations: [...MIGRATIONS, file('ee/migrations/0001.sql', 'CREATE TABLE gadgets (id text);')] })).toEqual(['services/api/migrations | gadgets | a table has no row in the register of stored results']);
    expect(found(withFile('ee/x/src/seal.ts', "import { createCipheriv } from 'node:crypto';"))).toEqual(['ee/x/src/seal.ts | ee/x/src/seal.ts | a module that signs or seals has no row in the register of stored results']);
    expect(found({ caches: [...INPUT.caches, 'services/api/src/other.ts memo'] })).toEqual([expect.stringContaining('a lasting collection has no row')]);
    expect(found(withFile('apps/web/src/more.ts', 'window.localStorage.clear();'))).toEqual([expect.stringContaining('a module that writes to the browser\'s storage has no row')]);
  });

  it('a row for something that is not there', () => {
    expect(found({ migrations: [...MIGRATIONS, file('services/api/migrations/0002.sql', 'DROP TABLE widgets;')] })).toEqual([expect.stringContaining('has a row for a table that is not there')]);
    expect(found(withFile('services/api/src/token.ts', 'export const nothing = 1;'))).toEqual([expect.stringContaining('has a row for a module that signs or seals that is not there')]);
    expect(found({ caches: [] })).toEqual([expect.stringContaining('has a row for a lasting collection that is not there')]);
    expect(found({}, { caches: { 'services/api/src/cache.ts held': { stores: ['gadgets'] } } })).toEqual([expect.stringContaining('a row names a store that has no row')]);
    expect(found({}, widgets({ home: ['services/api/src/gone.ts', 'services/api/src/store.ts'] }))).toEqual([expect.stringContaining('a module of its store that is not there')]);
  });

  it('a module that reads a record its row does not name, in a statement or through the builder', () => {
    expect(found(withFile('services/api/src/peek.ts', 'export const peek = (db) => db.query(\'SELECT 1 FROM widgets JOIN public.widget_runs r ON true\');'))).toEqual(['services/api/src/peek.ts | widget_runs | a record kept for diagnosis and audit is read only by the modules its row names']);
    expect(found(withFile('services/api/src/peek.ts', 'export const peek = (db) => db.selectFrom(\'widget_runs as r\');'))).toEqual([expect.stringContaining('services/api/src/peek.ts | widget_runs')]);
    expect(found(withFile('services/api/src/sweep.ts', 'export const sweep = (db) => db.query(\'DELETE FROM widget_runs\');'))).toEqual([]);
    expect(found(withFile('services/api/src/runs.ts', 'export const read = 1;'))).toEqual([expect.stringContaining('names a reader of a record that does not read it')]);
  });

  it('a module that takes a result out and is not named, a helper included', () => {
    expect(found(withFile('services/api/src/helper.ts', 'export const all = (store) => store.readWidget(2);'))).toEqual([expect.stringContaining('services/api/src/helper.ts | widgets | a module takes a stored result out')]);
    const passing: Partial<StoredResultsRegister> = widgets({ callers: { 'services/api/src/route.ts': { passesOn: 'widgetsOf', checks: ['requireView'] } } });
    expect(found(withFile('services/api/src/other.ts', 'export const other = () => widgetsOf(1);'), passing)).toEqual([expect.stringContaining('services/api/src/other.ts | widgets')]);
  });

  it('a named module that no longer calls its check, or no longer reads', () => {
    expect(found(withFile('services/api/src/route.ts', 'export const route = (deps) => deps.store.readWidget(1);'))).toEqual(['services/api/src/route.ts | requireView | takes a stored result of widgets out without its check']);
    expect(found(withFile('services/api/src/route.ts', 'export const route = () => requireView();'))).toEqual([expect.stringContaining('takes nothing out of its store')]);
  });

  it('a method many things have counts only beside the name of its store', () => {
    const named = widgets({ reads: ['get'], of: ['WidgetStore'] });
    const reading = withFile('services/api/src/route.ts', 'export async function route(store: WidgetStore) { await requireView(); return store.get(1); }').files;
    const beside = (...more: readonly SourceFile[]) => found({ files: [...reading, ...more] }, named);
    expect(beside(file('services/api/src/map.ts', 'export const one = (map) => map.get(1);'))).toEqual([]);
    expect(beside(file('services/api/src/map.ts', 'export const one = (store: WidgetStore) => store.get(1);'))).toEqual([expect.stringContaining('services/api/src/map.ts | widgets')]);
  });

  it('a row with no test of access or of a restricted type, or one test for both', () => {
    expect(found({}, widgets({ access: undefined as unknown as TestRef }))).toEqual([expect.stringContaining('names no test of a change of role or grant')]);
    expect(found({}, widgets({ restrictedTypes: undefined as unknown as TestRef }))).toEqual([expect.stringContaining('names no test of a restricted type')]);
    expect(found({}, widgets({ restrictedTypes: ACCESS }))).toEqual([expect.stringContaining('one test for a change of role or grant and for a restricted type')]);
  });

  it('a test that is not there, or is not run', () => {
    expect(found({}, widgets({ access: { file: ACCESS.file, title: 'is not there' } }))).toEqual([expect.stringContaining('is not in services/api/src/widgets.test.ts')]);
    expect(found({}, widgets({ restrictedTypes: { file: ACCESS.file, title: 'is not run' } }))).toEqual([expect.stringContaining('the test the row names of a restricted type is not in')]);
    expect(found({}, { webHeld: { file: 'apps/web/src/gone.test.ts', title: HELD.title } })).toEqual([expect.stringContaining('the browser\'s register')]);
  });

  it('a list rebuilt from audit events that selects or reads more than its row names', () => {
    const rebuilt = (body: string) => found(withFile('ee/ask/src/rebuild.ts', `export async function read(client, schema) { ${body} }`));
    expect(rebuilt("await client.query('SELECT detail, actor_id FROM audit_events');")).toEqual([expect.stringContaining('selects of the audit events something its row does not name')]);
    expect(rebuilt("use(row['actor_id']);")).toEqual([expect.stringContaining('row.actor_id')]);
    expect(rebuilt('use((detail as { delivered: unknown }).delivered);')).toEqual([expect.stringContaining('detail.delivered')]);
    expect(rebuilt('use(parsed.answer);')).toEqual([expect.stringContaining('parsed.answer')]);
    expect(rebuilt('const other = schema.parse(value); use(other);')).toEqual([expect.stringContaining('under a name its row does not list')]);
  });

  it('a guarded write made without its condition', () => {
    expect(found(withFile('services/api/src/guard.ts', 'export const guarded = (store) => ({ recordCheck: (check) => store.recordCheck(check) });'))).toEqual([expect.stringContaining('services/api/src/guard.ts | recordCheck | writes something of a source without the condition')]);
  });

  it('a check taken out of a serving path of this repository fails', () => {
    const path = 'ee/ask/src/assistant/thread-route.ts';
    const served = tree().files.find((each) => each.path === path);
    const text = served?.text ?? '';
    expect(text).toContain('checkTurns(');
    const files = [...tree().files.filter((each) => each.path !== path), file(path, text.replaceAll('checkTurns(', 'unchecked('))];
    expect(formatViolations(checkStoredResults({ ...tree(), files }, STORED_RESULTS_REGISTER))).toContain("imports 'checkTurns': takes a stored result of assistant threads out without its check");
  });
});

describe('the tables the migrations leave', () => {
  it('are those created and not dropped', () => {
    expect([...tablesOf([file('a/0001.sql', 'CREATE TABLE one (x int);', 'create table if not exists public.two (x int);'), file('a/0002.sql', 'DROP TABLE IF EXISTS one;')])]).toEqual(['two']);
  });
});
