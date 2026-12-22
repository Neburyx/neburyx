import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const PATTERN_EVENT_SCAN_ROOTS: readonly string[] = ['services', 'apps', 'packages', 'tools', 'ee'];

/** A statement that changes or removes a stored pattern event. The table is append-only: the database refuses these, and no code may even try. */
const TABLE = String.raw`(?:"?public"?\s*\.\s*)?"?pattern_events"?\b`;
const STATEMENTS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  { pattern: new RegExp(String.raw`\bUPDATE\s+(?:ONLY\s+)?${TABLE}`, 'gi'), label: 'UPDATE pattern_events' },
  { pattern: new RegExp(String.raw`\bDELETE\s+FROM\s+(?:ONLY\s+)?${TABLE}`, 'gi'), label: 'DELETE FROM pattern_events' },
  { pattern: new RegExp(String.raw`\bTRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?${TABLE}`, 'gi'), label: 'TRUNCATE pattern_events' },
];

/** The one permitted statement: the delete inside the body of the database function that removes history past the retention. */
const PURGE = { file: 'services/api/migrations/0040-audit-retention.sql', label: 'DELETE FROM pattern_events', body: /CREATE FUNCTION public\.audit_purge_pattern_events\b[\s\S]*?\bAS \$\$[\s\S]*?\$\$/ };

/** Where the permitted statement is in the file: the first one inside the function's body, or nowhere. */
function permittedAt(file: SourceFile, matches: readonly RegExpMatchArray[]): number | undefined {
  const body = PURGE.body.exec(file.text);
  if (body === null) return undefined;
  return matches.find((match) => match.index !== undefined && match.index > body.index && match.index < body.index + body[0].length)?.index;
}

/** Test files and the test support folder prove that the table refuses these statements, and this file names them to look for them. */
function isExempt(path: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(path) || path.startsWith('services/api/src/testing/') || path === 'tools/workspace-checks/src/architecture/pattern-events.ts';
}

export function checkPatternEvents(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (isExempt(file.path) || !/pattern_events/i.test(file.text)) continue;
    for (const { pattern, label } of STATEMENTS) {
      const matches = [...file.text.matchAll(pattern)];
      const permitted = file.path === PURGE.file && label === PURGE.label ? permittedAt(file, matches) : undefined;
      for (const match of matches.filter((found) => found.index !== permitted)) {
        const line = file.text.slice(0, match.index).split('\n').length;
        violations.push({ rule: 'pattern-events', file: file.path, line, specifier: label, reason: 'a pattern event is never changed or removed; the table is append-only' });
      }
    }
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
