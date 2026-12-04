import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const SOURCE_SCHEMA_SCAN_ROOTS: readonly string[] = ['services', 'apps', 'packages', 'ee'];

/** A statement that creates, changes or removes an index or a constraint of a graph. The product reads the customer's graph and never shapes it; an index is the operator's to add (see docs/benchmarks/ranked-read.md). */
const KIND = String.raw`(?:(?:RANGE|TEXT|POINT|LOOKUP|FULLTEXT|VECTOR)\s+)?(?:INDEX|CONSTRAINT)\b`;
const STATEMENTS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  { pattern: new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?${KIND}`, 'gi'), label: 'CREATE INDEX or CONSTRAINT' },
  { pattern: /\bDROP\s+(?:INDEX|CONSTRAINT)\b/gi, label: 'DROP INDEX or CONSTRAINT' },
  { pattern: /\bALTER\s+(?:INDEX|CONSTRAINT)\b/gi, label: 'ALTER INDEX or CONSTRAINT' },
];

/** The migrations are SQL files, not scanned. Test files, the test support folder (which builds test graphs) and this check, which names the statements to look for, are exempt. */
function isExempt(path: string): boolean {
  return !/\.[cm]?[jt]sx?$/.test(path) || /\.test\.[cm]?[jt]sx?$/.test(path) || path.startsWith('services/api/src/testing/') || path === 'tools/workspace-checks/src/architecture/source-schema.ts';
}

export function checkSourceSchema(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (isExempt(file.path)) continue;
    for (const { pattern, label } of STATEMENTS) {
      for (const match of file.text.matchAll(pattern)) {
        const line = file.text.slice(0, match.index).split('\n').length;
        violations.push({ rule: 'source-schema', file: file.path, line, specifier: label, reason: 'the product never creates, changes or drops an index or a constraint of a source' });
      }
    }
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
