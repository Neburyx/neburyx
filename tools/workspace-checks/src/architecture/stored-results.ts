import ts from 'typescript';
import { scriptKindOf } from './imports.js';
import { isInside } from './resolve.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const STORED_RESULTS_SCAN_ROOTS: readonly string[] = ['services', 'packages', 'ee', 'apps'];
export const MIGRATION_ROOTS: readonly string[] = ['services/api/migrations', 'ee/migrations'];

/** A test by its file and the title written in its `it` call. */
export interface TestRef {
  readonly file: string;
  readonly title: string;
}

/** What a module that takes a stored result out does with it: the checks it calls, the name it hands the result on under, or why it needs no check. */
type Caller = { readonly checks: readonly string[] } | { readonly passesOn: string; readonly checks?: readonly string[] } | { readonly none: string };

export interface StoreRow {
  /** What of a source is kept. */
  readonly holds: string;
  /** The methods and functions whose use takes a stored result out. */
  readonly reads: readonly string[];
  /** Where set, a use counts only in a module that also names one of these: for a method name many things have. */
  readonly of?: readonly string[];
  /** The modules that declare or implement the store. */
  readonly home: readonly string[];
  readonly callers: Readonly<Record<string, Caller>>;
  /** Proves refusal after a change of the person's role or grant. */
  readonly access: TestRef;
  /** Proves refusal once a type is restricted for the reader. */
  readonly restrictedTypes: TestRef;
}

/** A table keeps nothing of a source, is a record only the named modules read, or is kept for the named stores. */
export type TableRow = { readonly nothing: string } | { readonly diagnostic: readonly string[] } | { readonly stores: readonly string[] };
export type HeldBy = { readonly nothing: string } | { readonly stores: readonly string[] };

export interface StoredResultsRegister {
  readonly tables: Readonly<Record<string, TableRow>>;
  /** Every module that signs, hashes with a key or seals. */
  readonly signers: Readonly<Record<string, HeldBy>>;
  /** Every collection of the cache register that is said to hold more than one request's or the process's own things. */
  readonly caches: Readonly<Record<string, HeldBy>>;
  readonly stores: Readonly<Record<string, StoreRow>>;
  /** The modules of the browser that write to its storage, and what they write. */
  readonly webStorage: Readonly<Record<string, string>>;
  /** The browser's own register of the calls whose answer it keeps. */
  readonly webHeld: TestRef;
  /** The writes of something of a source that are made only while the recorded rules are the ones the process holds. */
  readonly recordedWrites: { readonly file: string; readonly writes: readonly string[]; readonly condition: string };
  /** The one place a list is rebuilt from audit events, and the only things it reads of them. */
  readonly auditRebuild: {
    readonly file: string;
    readonly selects: readonly string[];
    /** The members read of a row, of an event's detail and of each parsed part of it. */
    readonly members: Readonly<Record<string, readonly string[]>>;
  };
}

export interface StoredResultsInput {
  /** The sources of the scan roots, tests included. */
  readonly files: readonly SourceFile[];
  readonly migrations: readonly SourceFile[];
  /** The collections of the cache register, by key, that hold more than one request's or the process's own things. */
  readonly caches: readonly string[];
}

const REGISTER_FILE = 'tools/workspace-checks/src/architecture/stored-results-register.ts';

const isTest = (path: string): boolean => /\.test\.[cm]?[jt]sx?$/.test(path);
const isSupport = (path: string): boolean => /\.d\.ts$|test-support/.test(path) || /(^|\/)(testing|eval|test)\//.test(path);
const isServer = (path: string): boolean => /\.ts$/.test(path) && !isTest(path) && !isSupport(path) && (isInside(path, 'services/api/src') || isInside(path, 'packages/contracts/src') || /^ee\/[^/]+\/src\//.test(path));
const isBrowser = (path: string): boolean => isInside(path, 'apps/web/src') && !isTest(path) && !isSupport(path);

const violation = (file: string, specifier: string, reason: string, line = 1): Violation => ({ rule: 'stored-results', file, line, specifier, reason });

function parse(file: SourceFile): ts.SourceFile {
  return ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, scriptKindOf(file.path));
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** What a module uses: every member it takes off a value, every function it calls and every name it writes. */
interface Uses {
  readonly members: ReadonlySet<string>;
  readonly calls: ReadonlySet<string>;
  readonly names: ReadonlySet<string>;
}

function usesOf(file: SourceFile): Uses {
  const members = new Set<string>();
  const calls = new Set<string>();
  const names = new Set<string>();
  walk(parse(file), (node) => {
    if (ts.isIdentifier(node)) names.add(node.text);
    if (ts.isPropertyAccessExpression(node)) members.add(node.name.text);
    if (!ts.isCallExpression(node)) return;
    if (ts.isIdentifier(node.expression)) calls.add(node.expression.text);
    else if (ts.isPropertyAccessExpression(node.expression)) calls.add(node.expression.name.text);
  });
  return { members, calls, names };
}

/** The tables the migrations leave behind. */
export function tablesOf(migrations: readonly SourceFile[]): ReadonlySet<string> {
  const tables = new Set<string>();
  for (const file of [...migrations].sort((a, b) => a.path.localeCompare(b.path))) {
    const text = file.text.replace(/--[^\n]*/g, '');
    for (const [, verb, name] of text.matchAll(/\b(CREATE|DROP)\s+TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:public\.)?([a-z_]+)(?![\w.])/gi)) {
      if (verb?.toUpperCase() === 'CREATE') tables.add((name ?? '').toLowerCase());
      else tables.delete((name ?? '').toLowerCase());
    }
  }
  return tables;
}

/** The tables a module reads: in a statement it writes, or through the query builder. */
function tablesReadBy(file: SourceFile, tables: ReadonlySet<string>): ReadonlySet<string> {
  const read = new Set<string>();
  walk(parse(file), (node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      for (const [, table] of node.getText().matchAll(/(?<!\bDELETE\s{1,20})\b(?:FROM|JOIN)\s+(?:public\.)?([a-z_]+)/g)) if (table !== undefined && tables.has(table)) read.add(table);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(selectFrom|innerJoin|leftJoin|rightJoin|fullJoin)$/.test(node.expression.name.text)) {
      const [first] = node.arguments;
      const table = first !== undefined && ts.isStringLiteralLike(first) ? first.text.split(' ')[0]?.replace(/^public\./, '') : undefined;
      if (table !== undefined && tables.has(table)) read.add(table);
    }
  });
  return read;
}

/** The titles of the tests a file runs: a skipped or a planned one is not run. */
function titlesOf(file: SourceFile): ReadonlySet<string> {
  const titles = new Set<string>();
  walk(parse(file), (node) => {
    if (!ts.isCallExpression(node)) return;
    let callee: ts.Expression = node.expression;
    const steps: string[] = [];
    while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) {
      if (ts.isPropertyAccessExpression(callee)) steps.push(callee.name.text);
      callee = callee.expression;
    }
    if (!ts.isIdentifier(callee) || (callee.text !== 'it' && callee.text !== 'test') || steps.includes('skip') || steps.includes('todo')) return;
    const [title] = node.arguments;
    if (title !== undefined && ts.isStringLiteralLike(title)) titles.add(title.text);
  });
  return titles;
}

/** Criteria 1 and 6: every table, signer, lasting collection and browser storage has a row, and every row has one of them. */
function checkInventory(input: StoredResultsInput, register: StoredResultsRegister): Violation[] {
  const found: Violation[] = [];
  const both = (what: string, actual: readonly string[], rows: Readonly<Record<string, unknown>>, at: (name: string) => string) => {
    for (const name of actual) if (!Object.hasOwn(rows, name)) found.push(violation(at(name), name, `${what} has no row in the register of stored results`));
    for (const name of Object.keys(rows)) if (!actual.includes(name)) found.push(violation(REGISTER_FILE, name, `the register of stored results has a row for ${what} that is not there`));
  };
  both('a table', [...tablesOf(input.migrations)], register.tables, () => 'services/api/migrations');
  const server = input.files.filter((file) => isServer(file.path));
  const signs = server.filter((file) => /\b(signText|createHmac|createCipheriv|createSign|sealToken)\b/.test(file.text) && ['signText', 'createHmac', 'createCipheriv', 'createSign', 'sealToken'].some((name) => usesOf(file).names.has(name)));
  both('a module that signs or seals', signs.map((file) => file.path), register.signers, (name) => name);
  both('a lasting collection', input.caches, register.caches, (name) => name.split(' ')[0] ?? name);
  const stores = input.files.filter((file) => {
    if (!isBrowser(file.path) || !/localStorage|sessionStorage|indexedDB|setItem/.test(file.text)) return false;
    const used = usesOf(file);
    return used.calls.has('setItem') || ['localStorage', 'sessionStorage', 'indexedDB'].some((name) => used.names.has(name));
  });
  both('a module that writes to the browser\'s storage', stores.map((file) => file.path), register.webStorage, (name) => name);
  const named = [...Object.values(register.tables), ...Object.values(register.signers), ...Object.values(register.caches)].flatMap((row) => ('stores' in row ? row.stores : []));
  for (const name of new Set(named)) if (!Object.hasOwn(register.stores, name)) found.push(violation(REGISTER_FILE, name, 'a row names a store that has no row'));
  return found;
}

/** Criteria 2 and 5: only the named modules read a record, and only the named modules take a stored result out, each calling its check. */
function checkReaders(input: StoredResultsInput, register: StoredResultsRegister): Violation[] {
  const found: Violation[] = [];
  const server = input.files.filter((file) => isServer(file.path));
  const tables = tablesOf(input.migrations);
  const records = Object.entries(register.tables).flatMap(([table, row]) => ('diagnostic' in row ? [[table, row.diagnostic] as const] : []));
  const reading = new Map(server.map((file) => [file.path, tablesReadBy(file, tables)] as const));
  for (const [table, readers] of records) {
    for (const [path, read] of reading) if (read.has(table) && !readers.includes(path)) found.push(violation(path, table, 'a record kept for diagnosis and audit is read only by the modules its row names'));
    for (const path of readers) if (reading.get(path)?.has(table) !== true) found.push(violation(REGISTER_FILE, `${table} ${path}`, 'a row names a reader of a record that does not read it'));
  }
  const uses = new Map(server.map((file) => [file.path, usesOf(file)] as const));
  for (const [name, row] of Object.entries(register.stores)) {
    const passed = Object.values(row.callers).flatMap((caller) => ('passesOn' in caller ? [caller.passesOn] : []));
    const reads = (used: Uses): boolean =>
      passed.some((read) => used.calls.has(read)) || ((row.of === undefined || row.of.some((each) => used.names.has(each))) && row.reads.some((read) => used.members.has(read) || used.calls.has(read)));
    for (const path of row.home) if (!uses.has(path)) found.push(violation(REGISTER_FILE, `${name} ${path}`, 'a row names a module of its store that is not there'));
    for (const [path, used] of uses) {
      if (!row.home.includes(path) && reads(used) && !Object.hasOwn(row.callers, path)) found.push(violation(path, name, 'a module takes a stored result out and the row of its store does not name it, or what check it calls'));
    }
    for (const [path, caller] of Object.entries(row.callers)) {
      const used = uses.get(path);
      // a module that hands a result on is named for what it gives, which it may make without a use of its own
      if (used === undefined || (!reads(used) && !('passesOn' in caller))) {
        found.push(violation(REGISTER_FILE, `${name} ${path}`, 'a row names a module that takes nothing out of its store'));
        continue;
      }
      for (const check of 'checks' in caller ? (caller.checks ?? []) : []) if (!used.calls.has(check)) found.push(violation(path, check, `takes a stored result of ${name} out without its check`));
    }
  }
  return found;
}

/** Criterion 3, with the rule-added case apart: every store names a test of each kind, and each is there. */
function checkProofs(input: StoredResultsInput, register: StoredResultsRegister): Violation[] {
  const tests = new Map(input.files.filter((file) => isTest(file.path)).map((file) => [file.path, file] as const));
  const titles = new Map<string, ReadonlySet<string>>();
  const runs = ({ file, title }: TestRef): boolean => {
    const source = tests.get(file);
    if (source === undefined) return false;
    let held = titles.get(file);
    if (held === undefined) titles.set(file, (held = titlesOf(source)));
    return held.has(title);
  };
  const found: Violation[] = [];
  const check = (store: string, what: string, ref: TestRef | undefined) => {
    if (ref === undefined) found.push(violation(REGISTER_FILE, store, `the row names no test ${what}`));
    else if (!runs(ref)) found.push(violation(REGISTER_FILE, `${store}: ${ref.title}`, `the test the row names ${what} is not in ${ref.file}`));
  };
  for (const [name, row] of Object.entries(register.stores)) {
    check(name, 'of a change of role or grant', row.access);
    check(name, 'of a restricted type', row.restrictedTypes);
    if (row.access !== undefined && row.restrictedTypes !== undefined && row.access.file === row.restrictedTypes.file && row.access.title === row.restrictedTypes.title) {
      found.push(violation(REGISTER_FILE, name, 'the row names one test for a change of role or grant and for a restricted type'));
    }
  }
  check('browser answers', 'of the browser\'s register', register.webHeld);
  return found;
}

const bare = (node: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ? bare(node.expression) : node);

/** Criterion 7: the list rebuilt from audit events selects only what its row names and reads only the members it names. */
function checkAuditRebuild(input: StoredResultsInput, { auditRebuild }: StoredResultsRegister): Violation[] {
  const file = input.files.find((each) => each.path === auditRebuild.file);
  if (file === undefined) return [violation(REGISTER_FILE, auditRebuild.file, 'the list rebuilt from audit events is not there')];
  const found: Violation[] = [];
  const source = parse(file);
  const report = (node: ts.Node, specifier: string, reason: string) => found.push(violation(file.path, specifier, reason, source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1));
  const member = (node: ts.Node, of: string, name: string) => {
    const allowed = auditRebuild.members[of];
    if (allowed !== undefined && !allowed.includes(name)) report(node, `${of}.${name}`, 'reads of an audit event something its row does not name');
  };
  walk(source, (node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = node.getText(source);
      const select = /SELECT\s+([\s\S]*?)\s+FROM\s+audit_events\b/.exec(text)?.[1];
      if (/\bFROM\s+audit_events\b/.test(text) && (select === undefined || !auditRebuild.selects.includes(select))) report(node, select ?? 'audit_events', 'selects of the audit events something its row does not name');
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(bare(node.expression))) member(node, (bare(node.expression) as ts.Identifier).text, node.name.text);
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(bare(node.expression))) {
      member(node, (bare(node.expression) as ts.Identifier).text, ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : node.argumentExpression.getText(source));
    }
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined && ts.isCallExpression(node.initializer) && ts.isPropertyAccessExpression(node.initializer.expression) && node.initializer.expression.name.text === 'parse') {
      // a parsed part under another name, or taken apart, would be read with no rule
      if (!ts.isIdentifier(node.name) || !Object.hasOwn(auditRebuild.members, node.name.text)) report(node, node.name.getText(source), 'a parsed part of an audit event is held under a name its row does not list');
    }
  });
  return found;
}

/** Each of the guarded writes is made with the condition that the record still holds what this process was built with. */
function checkRecordedWrites(input: StoredResultsInput, { recordedWrites }: StoredResultsRegister): Violation[] {
  const file = input.files.find((each) => each.path === recordedWrites.file);
  if (file === undefined) return [violation(REGISTER_FILE, recordedWrites.file, 'the guard of the writes is not there')];
  const conditioned = new Set<string>();
  walk(parse(file), (node) => {
    if (!ts.isPropertyAssignment(node) || !ts.isIdentifier(node.name)) return;
    walk(node.initializer, (each) => {
      if (ts.isCallExpression(each) && ts.isIdentifier(each.expression) && each.expression.text === recordedWrites.condition) conditioned.add((node.name as ts.Identifier).text);
    });
  });
  return recordedWrites.writes.filter((write) => !conditioned.has(write)).map((write) => violation(file.path, write, 'writes something of a source without the condition that the recorded rules are the ones held'));
}

/**
 * A register of every place that keeps a result, a count or an element reference of a source, so that a new one fails the build until it says how it is checked on the way out. What each check decides is proved by the
 * test its row names; this proves that the row is there, that every module taking a result out is named and calls its check, and that the tests are there.
 */
export function checkStoredResults(input: StoredResultsInput, register: StoredResultsRegister): Violation[] {
  return [...checkInventory(input, register), ...checkReaders(input, register), ...checkProofs(input, register), ...checkAuditRebuild(input, register), ...checkRecordedWrites(input, register)].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.specifier.localeCompare(b.specifier));
}
