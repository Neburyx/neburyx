import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const AUDIT_ROUTING_SCAN_ROOTS: readonly string[] = ['services', 'ee', 'packages'];
export const AUDIT_INVENTORY_PATH = 'docs/audit-events.md';
/** Where the migrations are: a database function may write an event itself, in the transaction of the change it records. */
export const AUDIT_MIGRATION_ROOTS: readonly string[] = ['services/api/migrations', 'ee/migrations'];

/** Where an audit sink or a queue may be built: the audit module, the start-up module that wires it and the sink's own package (the extension builds none: it opens its stores through `openStores`). */
const CONSTRUCTION_ALLOWED: ReadonlySet<string> = new Set([
  'services/api/src/audit/queue.ts',
  'services/api/src/audit/wiring.ts',
  'services/api/src/audit/stdout-sink.ts',
  'services/api/src/audit/store-sink.ts',
  'services/api/src/start.ts',
  'ee/audit/src/sink.ts',
  'ee/audit/src/index.ts',
]);


const CONSTRUCTION = /\b(createAuditSink|createAuditStore|createStdoutSink|createAuditQueue|createEventQueue)\s*\(/g;
/** Any use of the sink the store mounted, called or only named (an alias would hide the call): the wiring hands it to the queue and to the privileged member, and nothing else holds it. */
const MOUNTED_SINK = /\bmounted\w*\??\.sink\b/g;

/** Where the member of the seams that holds the event of a read is named: the seams, the wiring that builds it, the start-up module that hands it on, the gate that records through it, the assembly of the gate, the application that gives it to the services that record a delivery, the command that tests a source, the dependencies of the gate that require it, the Community seams that name the writer that keeps nothing, and the `init` command, the named exception that reads before a store exists. */
const READ_AUDIT_ALLOWED: ReadonlySet<string> = new Set(['services/api/src/seams/seams.ts', 'services/api/src/audit/wiring.ts', 'services/api/src/start.ts', 'services/api/src/gate/gate.ts', 'services/api/src/gate/assemble.ts', 'services/api/src/gate/source-gate.ts', 'services/api/src/app.ts', 'services/api/src/source-test/command.ts', 'services/api/src/gate/deps.ts', 'services/api/src/seams/community-seams.ts', 'services/api/src/init/command.ts']);
const READ_AUDIT_NAME = /\breadAudit\w*\b/g;
const WIRING_PATH = 'services/api/src/audit/wiring.ts';
const GATE_PATH = 'services/api/src/gate/gate.ts';
const START_PATH = 'services/api/src/start.ts';

const DOTTED = String.raw`([a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+)`;
const ACTION_LITERALS: readonly RegExp[] = [
  new RegExp(String.raw`\b(?:action|auditAction)\s*:\s*'${DOTTED}'`, 'g'),
  new RegExp(String.raw`\b[A-Z][A-Z0-9_]*ACTION[A-Z0-9_]*\s*=\s*'${DOTTED}'`, 'g'),
];
/** A statement of a migration that records an event: the event is the first dotted literal it passes to `audit_append`. */
const SQL_ACTION = new RegExp(String.raw`\b(?:PERFORM|SELECT)\s+(?:public\.)?audit_append\s*\([^;]*?'${DOTTED}'`, 'g');
const isMigration = (path: string): boolean => path.endsWith('.sql');
/** Two files name their actions in a way the general patterns do not see: a table of the pattern events, and the function that says which event a close, an archive or a reopen is. */
const FILE_PATTERNS: Readonly<Record<string, RegExp>> = {
  'services/api/src/patterns/pattern-events.ts': new RegExp(String.raw`:\s*'(pattern\.[a-z]+)'`, 'g'),
  'services/api/src/investigations/status-change.ts': new RegExp(String.raw`'(investigation\.[a-z]+)'`, 'g'),
};

function isExempt(path: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(path) || path.includes('/testing/') || path.endsWith('.d.ts');
}

const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length;

export interface InventoryRow {
  readonly action: string;
  /** What the event records: `any`, or the result a row is about (an export that was refused is queued, one that was made is privileged). */
  readonly result: string;
  readonly path: 'queued' | 'durable' | 'privileged';
  readonly files: readonly string[];
  /** The reason the row gives for its path. */
  readonly why: string;
}

const ROW = /^\|\s*`([^`]+)`\s*\|\s*([a-z]+)\s*\|\s*(queued|durable|privileged)\s*\|\s*([^|]*)\|([^\n]*)$/;

/** The rows of the table in the inventory document: the action, the result, the path and the files that write it. */
export function readInventory(text: string): readonly InventoryRow[] {
  const rows: InventoryRow[] = [];
  for (const line of text.split('\n')) {
    const match = ROW.exec(line);
    if (match === null) continue;
    const [, action, result, path, cell, reason] = match;
    if (action === undefined || result === undefined || (path !== 'queued' && path !== 'durable' && path !== 'privileged') || cell === undefined) continue;
    rows.push({ action, result, path, files: [...cell.matchAll(/`([^`]+)`/g)].flatMap((file) => (file[1] === undefined ? [] : [file[1]])), why: (reason ?? '').replace(/\|\s*$/, '').trim() });
  }
  return rows;
}

function actionsOf(file: SourceFile): readonly { readonly action: string; readonly line: number }[] {
  const found: { action: string; line: number }[] = [];
  const extra = FILE_PATTERNS[file.path];
  const general = extra === undefined ? ACTION_LITERALS : [...ACTION_LITERALS, extra];
  const patterns = isMigration(file.path) ? [SQL_ACTION] : general;
  for (const pattern of patterns) {
    for (const match of file.text.matchAll(pattern)) {
      if (match[1] !== undefined && match.index !== undefined) found.push({ action: match[1], line: lineOf(file.text, match.index) });
    }
  }
  return found;
}

interface RecordCall {
  readonly index: number;
  readonly passesTransaction: boolean;
  /** A call on a queued handle, or one that records a failed attempt: neither is the privileged success. */
  readonly exempt: boolean;
}

/** The calls of `.record(`, with their arguments read to the matching parenthesis. */
function recordCalls(text: string): readonly RecordCall[] {
  const calls: RecordCall[] = [];
  for (const match of text.matchAll(/([A-Za-z_.?]*)\.record\(/g)) {
    const start = (match.index ?? 0) + match[0].length;
    let depth = 1;
    let end = start;
    while (end < text.length && depth > 0) {
      const char = text[end];
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      end += 1;
    }
    const args = text.slice(start, end);
    calls.push({ index: match.index ?? 0, passesTransaction: /\{\s*transaction\s*\}/.test(args), exempt: /refusal/i.test(match[1] ?? '') || /result:\s*'failed'/.test(args) });
  }
  return calls;
}

/** Whether a file of the folder of the writer passes the transaction of its change to the sink as the options of a record call. */
function writesInTransaction(product: readonly SourceFile[], path: string): boolean {
  const folder = path.slice(0, path.lastIndexOf('/') + 1);
  return product.some((file) => file.path.startsWith(folder) && !file.path.slice(folder.length).includes('/') && /\{\s*transaction\s*\}/.test(file.text));
}

const EXTENSION_PREFIX = 'ee/';
/** The helpers of the extension that store a delivery event on the durable writer and reject when it cannot be stored. */
const DELIVERY_HELPERS: readonly string[] = ['storeThreadDelivery', 'storeNotesRead', 'storeCopyAttempt'];
const DURABLE_RECEIVER = /(?:writer|durable)\w*$/i;
const QUEUED_RECEIVER = /(?:^|\.)(?:audit|sink)$/;
/** What shows that a file writes through the durable writer: a call on it, a delivery helper, the closing-event writers of the question routes and the turn, the audited model call (its sink is the durable writer, wired in `ee/ask/src/index.ts`), or the call of the view answer that makes one. A bare word such as `durable` is no evidence. */
const DURABLE_EVIDENCE = /\b(?:writer|durable)\w*\??\.record\(|\b(?:storeThreadDelivery|storeNotesRead|storeCopyAttempt|writeEvent|bookkeepEvent|withTurnAudit|startModelCall|AuditedModelCall)\b|\boptions\.model\(|\bawait overview\(/;

interface WriteCall {
  readonly index: number;
  readonly receiver: string;
  readonly awaited: boolean;
  readonly caught: boolean;
}

function callEnd(text: string, from: number, [opening, closing]: readonly [string, string] = ['(', ')']): number {
  let depth = 1;
  let end = from;
  while (end < text.length && depth > 0) {
    const char = text[end];
    if (char === opening) depth += 1;
    else if (char === closing) depth -= 1;
    end += 1;
  }
  return end;
}

/** The calls of `.record(` in a file of the extension: the receiver, whether the call is awaited or returned, and whether a `.catch` follows it. */
function extensionRecordCalls(text: string): readonly WriteCall[] {
  const calls: WriteCall[] = [];
  for (const match of text.matchAll(/\.record\(/g)) {
    const index = match.index ?? 0;
    const before = text.slice(0, index).trimEnd().replace(/\?$/, '');
    const receiver = /([A-Za-z_][\w?.]*)$/.exec(before)?.[1] ?? '';
    const head = before.slice(0, before.length - receiver.length).trimEnd();
    calls.push({ index, receiver, awaited: /\b(?:await|return)$/.test(head), caught: /^\s*\.catch\(/.test(text.slice(callEnd(text, index + match[0].length))) });
  }
  return calls;
}

/** The calls of a delivery helper (its own definition is not one). */
function helperCalls(text: string): readonly (WriteCall & { readonly name: string })[] {
  const calls: (WriteCall & { readonly name: string })[] = [];
  for (const match of text.matchAll(new RegExp(String.raw`(?<!function\s)\b(${DELIVERY_HELPERS.join('|')})\(`, 'g'))) {
    const index = match.index ?? 0;
    const head = text.slice(0, index).trimEnd();
    calls.push({ name: match[1] ?? '', index, receiver: '', awaited: /\b(?:await|return)$/.test(head) && !/\b(?:import|export)\b[^;]*$/.test(head), caught: /^\s*\.catch\(/.test(text.slice(callEnd(text, index + match[0].length))) });
  }
  return calls;
}

/** Holds the rows for events written under `ee/` to their path, file by file. A file that carries only durable rows queues nothing; one that carries only queued rows writes nothing on the durable writer; a durable row shows durable evidence in its file, and every write on the durable writer, or through a delivery helper, is awaited and not swallowed. A queued row has a reason. */
function checkExtensionRows(inventory: readonly InventoryRow[], byPath: ReadonlyMap<string, SourceFile>, report: (file: string, line: number, specifier: string, reason: string) => void): void {
  const rowsOfFile = new Map<string, InventoryRow[]>();
  for (const row of inventory) {
    for (const path of row.files) {
      if (path.startsWith(EXTENSION_PREFIX) && !isMigration(path)) rowsOfFile.set(path, [...(rowsOfFile.get(path) ?? []), row]);
    }
  }
  for (const [path, rows] of rowsOfFile) {
    const file = byPath.get(path);
    if (file === undefined) continue;
    // a privileged event of the extension is written on the attached durable writer, through the transaction of its change: held to the durable writer's rules too
    const durable = rows.filter((row) => row.path === 'durable' || row.path === 'privileged');
    const queued = rows.filter((row) => row.path === 'queued');
    const calls = extensionRecordCalls(file.text);
    for (const row of queued) {
      if (row.why === '') report(AUDIT_INVENTORY_PATH, 1, row.action, 'a queued row of the extension states why the event may be lost');
    }
    if (durable.length > 0) {
      const row = durable[0];
      if (row !== undefined && !DURABLE_EVIDENCE.test(file.text)) report(path, 1, row.action, 'the row says durable but the file does not write through the attached durable writer');
      for (const call of calls.filter((entry) => DURABLE_RECEIVER.test(entry.receiver))) {
        if (!call.awaited) report(path, lineOf(file.text, call.index), call.receiver, 'a write on the durable writer is awaited: a write that is not awaited releases the delivery before its event is stored');
        if (call.caught) report(path, lineOf(file.text, call.index), call.receiver, 'a write on the durable writer is not followed by a `.catch` that swallows its rejection');
      }
      for (const call of helperCalls(file.text)) {
        if (!call.awaited) report(path, lineOf(file.text, call.index), call.name, 'a delivery helper is awaited or returned: a call that is not awaited releases the delivery before its event is stored');
        if (call.caught) report(path, lineOf(file.text, call.index), call.name, 'a delivery helper is not followed by a `.catch` that swallows its rejection');
      }
    }
    if (queued.length > 0 && durable.length === 0) {
      const row = queued[0];
      if (row !== undefined && !calls.some((call) => QUEUED_RECEIVER.test(call.receiver)) && !/\bauditConfirmation\(/.test(file.text)) report(path, 1, row.action, 'the row says queued but the file does not write through the queued handle');
      for (const call of calls.filter((entry) => DURABLE_RECEIVER.test(entry.receiver))) report(path, lineOf(file.text, call.index), call.receiver, 'the row says queued but the file writes on the durable writer');
    }
    if (durable.length > 0 && queued.length === 0) {
      for (const call of calls.filter((entry) => QUEUED_RECEIVER.test(entry.receiver))) report(path, lineOf(file.text, call.index), call.receiver, 'the row says durable but the file writes through the queued handle');
    }
  }
}

/** The calls that record the refusal of a request under the action they are given, up to the object they are given, spread into another or not. */
const REFUSAL_CALL = /\b(?:requireView|access\.require|changingPattern|patternWrite|refuseUnreadable|refuseType|refuseHidden|refuseNotOwner|noteHidden)\(\s*(?:\{\s*\.\.\.)?$/;
const REFUSAL_RESULT = /\bresult:\s*'(?:denied|refused|failed)'/;

/** Where a file uses an action: its literal and each constant that names it, without the constant’s declaration and its import. */
function usesOf(text: string, action: string): readonly number[] {
  const literal = `'${action.replaceAll('.', '\\.')}'`;
  const constants = [...text.matchAll(new RegExp(String.raw`\b([A-Z][A-Z0-9_]*)\s*=\s*${literal}`, 'g'))].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
  const declares = (start: number, end: number): boolean => /=\s*$/.test(text.slice(0, start)) || /^\s*=(?!=)/.test(text.slice(end)) || /^\s*import\b/.test(text.slice(text.lastIndexOf('\n', start) + 1, start));
  return [literal, ...constants.map((name) => String.raw`\b${name}\b`)].flatMap((pattern) => [...text.matchAll(new RegExp(pattern, 'g'))].flatMap((match) => (declares(match.index, match.index + match[0].length) ? [] : [match.index])));
}

/** Whether the object literal that opens at `open` is held in a constant that is only ever passed to calls that refuse. */
function heldForRefusals(text: string, open: number): boolean {
  const name = /\bconst\s+(\w+)\s*=\s*$/.exec(text.slice(0, open))?.[1];
  if (name === undefined) return false;
  const passed = [...text.matchAll(new RegExp(String.raw`(?<=[(,]\s*|\.\.\.)${name}(?=\s*[,)}])`, 'g'))];
  return passed.length > 0 && passed.every((use) => REFUSAL_CALL.test(text.slice(0, use.index)));
}

/** Whether the use at `index` is in an object literal that records a refusal: one given to a call that refuses, or one with the result of a refusal. */
function isRefusal(text: string, index: number): boolean {
  let open = index;
  for (let depth = 0; open >= 0; open -= 1) {
    if (text[open] === '}') depth += 1;
    else if (text[open] === '{') {
      if (depth === 0) break;
      depth -= 1;
    }
  }
  if (open < 0 || text.slice(open, index).includes(';')) return false;
  return REFUSAL_CALL.test(text.slice(0, open)) || heldForRefusals(text, open) || REFUSAL_RESULT.test(text.slice(open, callEnd(text, open + 1, ['{', '}'])));
}

/** A row of a durable read whose action is only ever written for a refusal says the read is recorded when nothing records it. */
function checkDurableReads(inventory: readonly InventoryRow[], byPath: ReadonlyMap<string, SourceFile>, report: (file: string, line: number, specifier: string, reason: string) => void): void {
  for (const row of inventory) {
    if (row.path !== 'durable' || (row.result !== 'any' && row.result !== 'success')) continue;
    const uses = row.files.flatMap((path) => {
      const file = byPath.get(path);
      return file === undefined || isMigration(path) ? [] : usesOf(file.text, row.action).map((index) => ({ path, text: file.text, index }));
    });
    const first = uses[0];
    if (first !== undefined && uses.every((use) => isRefusal(use.text, use.index))) report(first.path, lineOf(first.text, first.index), row.action, 'the row says a durable read, but this action is only written for a refusal: nothing records the read');
  }
}

export function checkAuditRouting(files: readonly SourceFile[], inventoryText: string): Violation[] {
  const violations: Violation[] = [];
  const report = (file: string, line: number, specifier: string, reason: string): void => void violations.push({ rule: 'audit-routing', file, line, specifier, reason });
  const product = files.filter((file) => !isExempt(file.path));
  for (const file of product) {
    if (!CONSTRUCTION_ALLOWED.has(file.path)) {
      for (const match of file.text.matchAll(CONSTRUCTION)) report(file.path, lineOf(file.text, match.index ?? 0), match[1] ?? '', 'an audit sink or queue is built only in the audit module, the start-up module and the extension\'s own factory');
    }
    if (!CONSTRUCTION_ALLOWED.has(file.path)) {
      for (const match of file.text.matchAll(MOUNTED_SINK)) report(file.path, lineOf(file.text, match.index ?? 0), 'mounted.sink', 'the sink the store mounted is held only by the wiring: an event is recorded through the queued or the privileged member of the seams');
    }
  }

  for (const file of product) {
    if (READ_AUDIT_ALLOWED.has(file.path)) continue;
    for (const match of file.text.matchAll(READ_AUDIT_NAME)) report(file.path, lineOf(file.text, match.index ?? 0), match[0], 'the event of a read of a source is recorded by the gate through the member built by the wiring: nothing else names it, so no other handle can take its place');
  }
  const wiring = product.find((file) => file.path === WIRING_PATH);
  if (wiring !== undefined) {
    const from = wiring.text.search(/\n\s*readAudit:/);
    const to = wiring.text.indexOf('privilegedAudit:', from);
    const body = from < 0 ? '' : wiring.text.slice(from, to < 0 ? undefined : to);
    if (from < 0 || !/\bawait\s+[\w.]*store\.sink\.record\(/.test(body)) report(WIRING_PATH, 1, 'readAudit', 'the member for the event of a read writes to the built-in store and awaits it: a write that is not awaited would release the read before its event is stored');
    else if (/queue\.sink|communityAudit/.test(body)) report(WIRING_PATH, lineOf(wiring.text, from), 'readAudit', 'the member for the event of a read is never the queue and never the Community default that keeps nothing');
  }
  const gate = product.find((file) => file.path === GATE_PATH);
  if (gate !== undefined) {
    for (const match of gate.text.matchAll(/seams\.audit\b/g)) report(GATE_PATH, lineOf(gate.text, match.index ?? 0), 'seams.audit', 'the gate records the event of a read through `readAuditOf(seams)`, never through the queued member');
    if (!/\bawait\s+readAuditOf\(/.test(gate.text)) report(GATE_PATH, 1, 'readAuditOf', 'the gate awaits the event of a read, recorded through `readAuditOf(seams)`: a write that is not awaited would release the read before its event is stored');
  }
  const start = product.find((file) => file.path === START_PATH);
  if (start !== undefined && !/readAudit:\s*audit\.readAudit/.test(start.text)) report(START_PATH, 1, 'readAudit', 'the application\'s seams carry the read member that the wiring built, so no read is answered with the event of a test seam or the queue');
  const inventory = readInventory(inventoryText);
  const byAction = new Map<string, InventoryRow[]>();
  for (const row of inventory) byAction.set(row.action, [...(byAction.get(row.action) ?? []), row]);
  const byPath = new Map(product.map((file) => [file.path, file]));
  for (const file of product) {
    for (const { action, line } of actionsOf(file)) {
      const rows = byAction.get(action);
      if (rows === undefined) report(file.path, line, action, `the event is not in ${AUDIT_INVENTORY_PATH}: say whether it is queued, durable or privileged, and why`);
      else if (!rows.some((row) => row.files.includes(file.path))) report(file.path, line, action, `the file is not among the writers of this event in ${AUDIT_INVENTORY_PATH}`);
    }
  }
  for (const row of inventory) {
    for (const path of row.files) {
      const file = byPath.get(path);
      const found = file !== undefined && actionsOf(file).some((entry) => entry.action === row.action);
      if (!found) report(AUDIT_INVENTORY_PATH, 1, row.action, `no longer written in ${path}: remove it from the inventory`);
      else if (isMigration(path)) {
        if (row.path !== 'privileged') report(AUDIT_INVENTORY_PATH, 1, row.action, 'an event the database writes with its change is privileged');
      } else if (row.path === 'privileged') {
        const calls = recordCalls(file.text);
        const bad = calls.find((call) => !call.exempt && !call.passesTransaction);
        if (bad !== undefined) report(path, lineOf(file.text, bad.index), row.action, 'a call that records an event of a privileged writer passes `{ transaction }` as its options (a queued refusal goes through `refusalAudit`, a failed attempt carries `result: \'failed\'`)');
        else if (calls.length === 0 && !writesInTransaction(product, path)) report(path, 1, row.action, 'a privileged event is written through the transaction of its change');
      } else if (row.path === 'queued' && row.result === 'refused' && !/\brefusalAudit\.record\(/.test(file?.text ?? '')) report(path, 1, row.action, 'a refusal is recorded through the queued member `refusalAudit`');
    }
  }
  checkDurableReads(inventory, byPath, report);
  checkExtensionRows(inventory, byPath, report);
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.specifier.localeCompare(b.specifier));
}
