import ts from 'typescript';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const TEAM_TABLE_SCAN_ROOTS: readonly string[] = ['services', 'apps', 'packages', 'tools', 'ee'];

/** The one file that writes the tables of teams: the sync at sign-in. */
const TEAM_SYNC_PATH = 'ee/auth/src/sso/teams.ts';

/** The statements of the sync, whole. Any other naming of the tables there, a read above all, is reported; a change to the sync changes this list with it. */
const TEAM_SYNC_STATEMENTS: readonly string[] = [
  `INSERT INTO teams (id, origin, external_group_id, name, synced_at)
   SELECT id, 'sso', name, name, now() FROM unnest($1::uuid[], $2::text[]) WITH ORDINALITY AS named (id, name, place) ORDER BY place
   ON CONFLICT (external_group_id) DO UPDATE SET synced_at = GREATEST(teams.synced_at, EXCLUDED.synced_at)
   RETURNING id`,
  `DELETE FROM team_members m USING teams t WHERE t.id = m.team_id AND t.origin = 'sso' AND m.user_id = $1 AND m.team_id <> ALL ($2::uuid[])`,
  `INSERT INTO team_members (team_id, user_id, synced_at) SELECT id, $2, now() FROM unnest($1::uuid[]) AS named (id)
   ON CONFLICT (team_id, user_id) DO NOTHING`,
  `UPDATE team_members SET synced_at = now() WHERE user_id = $2 AND team_id = ANY ($1::uuid[]) AND (synced_at IS NULL OR synced_at < now())`,
];

const SCHEMA = String.raw`(?:ONLY\s+)?(?:"?public"?\s*\.\s*)?"?`;
/** A query builder's call, with the table as its first text or as one of a list. */
const BUILDER = String.raw`(?:selectFrom|insertInto|updateTable|deleteFrom|innerJoin|leftJoin|rightJoin|fullJoin|crossJoin)\(\s*(?:\[[^\]]*?)?['"\x60](?:public\.)?`;
/** The table of memberships by its name alone, and the table of teams where a statement or a query builder reads or writes it. */
const TEAM_TABLES = new RegExp(String.raw`\bteam_members\b|\b(?:FROM|JOIN|INTO|UPDATE|USING|TABLE)\s+${SCHEMA}teams\b|\bFROM\s+[\w."]+(?:\s+(?:AS\s+)?\w+)?(?:\s*,\s*[\w."]+(?:\s+(?:AS\s+)?\w+)?)*?\s*,\s*${SCHEMA}teams\b|\b${BUILDER}teams\b`, 'gi');

const oneLine = (statement: string): string => statement.split(/\s+/).join(' ').trim();

/** The sync's own statements taken out, each once, with the lines they held left in place. Only an argument of a call that is that literal and nothing else counts, in brackets or not: a text something is joined to is another statement. */
function withoutSync(text: string): string {
  const left = new Set(TEAM_SYNC_STATEMENTS.map(oneLine));
  const spans: (readonly [number, number])[] = [];
  const source = ts.createSourceFile('sync.ts', text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      for (let argument of node.arguments) {
        while (ts.isParenthesizedExpression(argument)) argument = argument.expression;
        if (ts.isStringLiteralLike(argument) && left.delete(oneLine(argument.text))) spans.push([argument.getStart(source), argument.getEnd()]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return spans.sort((a, b) => b[0] - a[0]).reduce((kept, [start, end]) => kept.slice(0, start) + kept.slice(start, end).replace(/[^\n]/g, '') + kept.slice(end), text);
}

/** Test files and test support build rows to prove what a membership does; this file names what it looks for, and the register of stored results names every table and reads none. */
function isExempt(path: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(path) || /-test-support\.[cm]?[jt]s$/.test(path) || path.startsWith('services/api/src/testing/') || path === 'tools/workspace-checks/src/architecture/stored-results-register.ts' || path === 'tools/workspace-checks/src/architecture/team-tables.ts';
}

/** A team opens nothing: nothing that says who a person is, or what a read through the gate may do, reads who is in one. */
export function checkTeamTables(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (isExempt(file.path)) continue;
    const text = file.path === TEAM_SYNC_PATH ? withoutSync(file.text) : file.text;
    for (const match of text.matchAll(TEAM_TABLES)) {
      const line = text.slice(0, match.index ?? 0).split('\n').length;
      violations.push({ rule: 'team-tables', file: file.path, line, specifier: match[0], reason: 'a team gives no access: only the statements of the sync at sign-in name the tables of teams, and nothing that resolves a principal or authorizes a read may' });
    }
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
