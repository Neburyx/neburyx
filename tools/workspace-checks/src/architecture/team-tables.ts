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

/** The one file the console reads the teams through. */
const TEAM_STORE_PATH = 'ee/auth/src/teams/console-teams.ts';

/** The statements of the console's store, whole, as the sync's are. */
const TEAM_STORE_STATEMENTS: readonly string[] = [
  `WITH listed AS (
     SELECT t.id, t.name, t.version, t.created_at, t.synced_at
       FROM teams t
      WHERE t.origin = CASE WHEN $1::text = 'sso' THEN 'sso' ELSE 'local' END
   ), anchor AS (
     SELECT name, id FROM listed WHERE id = $3::uuid
   )
   SELECT counted.total, counted.anchor_name, page.id, page.name, page.version, page.created_at, page.synced_at,
          (SELECT COUNT(*) FROM team_members m JOIN users u ON u.id = m.user_id
            WHERE m.team_id = page.id
              AND (u.issuer, u.subject) <> ('local', 'local')
              AND (($1::text = 'user_based' AND u.issuer = 'local' AND NOT u.break_glass)
                OR ($1::text = 'sso' AND (u.issuer = $2 OR u.break_glass))))::integer AS members
     FROM (SELECT (SELECT COUNT(*) FROM listed)::integer AS total,
                  (SELECT name FROM anchor) AS anchor_name) AS counted
     LEFT JOIN LATERAL (
       SELECT * FROM listed l
        WHERE $3::uuid IS NULL OR (l.name, l.id) > (SELECT name, id FROM anchor)
        ORDER BY l.name, l.id
        LIMIT $4
     ) AS page ON true
    ORDER BY page.name, page.id`,
  `WITH team AS (
     SELECT t.id, t.version FROM teams t WHERE t.id = $3::uuid AND t.origin = CASE WHEN $1::text = 'sso' THEN 'sso' ELSE 'local' END
   ), listed AS (
     SELECT u.id, u.display_name, u.email, u.role, u.status, u.break_glass, m.synced_at,
            CASE WHEN $1::text = 'user_based' THEN u.login_name END AS sign_in_name,
            $1::text = 'user_based' AND u.status = 'active' AND COALESCE(c.locked_until > now(), false) AS locked
       FROM team
       JOIN team_members m ON m.team_id = team.id
       JOIN users u ON u.id = m.user_id
       LEFT JOIN local_credentials c ON c.user_id = u.id
      WHERE (u.issuer, u.subject) <> ('local', 'local')
        AND (($1::text = 'user_based' AND u.issuer = 'local' AND NOT u.break_glass)
          OR ($1::text = 'sso' AND (u.issuer = $2 OR u.break_glass)))
   ), anchor AS (
     SELECT break_glass, display_name, id FROM listed WHERE id = $4::uuid
   )
   SELECT counted.total, counted.version, counted.anchor_name, page.id, page.display_name, page.email, page.sign_in_name, page.role, page.status, page.locked, page.synced_at
     FROM (SELECT (SELECT COUNT(*) FROM listed)::integer AS total,
                  (SELECT display_name FROM anchor) AS anchor_name, team.version
             FROM team) AS counted
     LEFT JOIN LATERAL (
       SELECT * FROM listed l
        WHERE $4::uuid IS NULL OR (l.break_glass, l.display_name, l.id) > (SELECT break_glass, display_name, id FROM anchor)
        ORDER BY l.break_glass, l.display_name, l.id
        LIMIT $5
     ) AS page ON true
    ORDER BY page.break_glass, page.display_name, page.id`,
  `SELECT name, version FROM teams WHERE id = $1 AND origin = 'local' FOR UPDATE`,
  `INSERT INTO teams (id, origin, name, name_key, created_at) VALUES ($1, 'local', $2, $3, clock_timestamp()) RETURNING version`,
  `UPDATE teams SET name = $2, name_key = $3, version = version + 1 WHERE id = $1 RETURNING version`,
  `DELETE FROM team_members WHERE team_id = $1`,
  `DELETE FROM teams WHERE id = $1`,
  `SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2`,
  `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`,
  `DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`,
  `UPDATE teams SET version = version + 1 WHERE id = $1 RETURNING version`,
];

/** What the store may not name or do: it shows people in teams and changes teams, never what anyone may read. */
const BEYOND_THE_STORE = /\b(?:source_grants|sessions)\b|\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"?public"?\s*\.\s*)?"?users\b/gi;
const STORE_IMPORT = /(?:from\s+|import\s*\(\s*)['"][^'"]*console-teams(?:\.js)?['"]/g;
const STORE_IMPORTERS: ReadonlySet<string> = new Set(['ee/auth/src/identity.ts']);
/** The member of an extension that hands the store out, and the files that may name it: its declaration, the wiring and the console's list of teams. */
const STORE_MEMBER = /\bconsoleTeams\b/g;
const MEMBER_USERS: ReadonlySet<string> = new Set(['packages/contracts/src/extension.ts', 'ee/auth/src/identity.ts', 'services/api/src/profile/compose.ts', 'services/api/src/app.ts', 'services/api/src/directory/teams.ts']);

const SCHEMA = String.raw`(?:ONLY\s+)?(?:"?public"?\s*\.\s*)?"?`;
/** A query builder's call, with the table as its first text or as one of a list. */
const BUILDER = String.raw`(?:selectFrom|insertInto|updateTable|deleteFrom|innerJoin|leftJoin|rightJoin|fullJoin|crossJoin)\(\s*(?:\[[^\]]*?)?['"\x60](?:public\.)?`;
/** The table of memberships by its name alone, and the table of teams where a statement or a query builder reads or writes it. */
const TEAM_TABLES = new RegExp(String.raw`\bteam_members\b|\b(?:FROM|JOIN|INTO|UPDATE|USING|TABLE)\s+${SCHEMA}teams\b|\bFROM\s+[\w."]+(?:\s+(?:AS\s+)?\w+)?(?:\s*,\s*[\w."]+(?:\s+(?:AS\s+)?\w+)?)*?\s*,\s*${SCHEMA}teams\b|\b${BUILDER}teams\b`, 'gi');

const oneLine = (statement: string): string => statement.split(/\s+/).join(' ').trim();

/** A file's own listed statements taken out, each once, with the lines they held left in place. Only an argument of a call that is that literal and nothing else counts, in brackets or not: a text something is joined to is another statement. */
function withoutListed(text: string, statements: readonly string[]): string {
  const left = new Set(statements.map(oneLine));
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

/** Test files and test support build rows to prove what a membership does; this file names what it looks for, the register of stored results names every table and reads none, and a mutant of the authorization suite writes the back door its test must catch. */
function isExempt(path: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(path) || /-test-support\.[cm]?[jt]s$/.test(path) || path.startsWith('services/api/src/testing/') || path === 'tools/workspace-checks/src/architecture/stored-results-register.ts' || path === 'tools/workspace-checks/src/architecture/team-tables.ts' || path === 'tools/authorization-suite/src/mutants.ts';
}

const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length;

/** A team opens nothing: nothing that says who a person is, or what a read through the gate may do, reads who is in one. */
export function checkTeamTables(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  const report = (file: SourceFile, text: string, pattern: RegExp, reason: string): void => {
    for (const match of text.matchAll(pattern)) violations.push({ rule: 'team-tables', file: file.path, line: lineOf(text, match.index ?? 0), specifier: match[0], reason });
  };
  for (const file of files) {
    if (isExempt(file.path)) continue;
    const statements = file.path === TEAM_SYNC_PATH ? TEAM_SYNC_STATEMENTS : file.path === TEAM_STORE_PATH ? TEAM_STORE_STATEMENTS : undefined;
    report(file, statements === undefined ? file.text : withoutListed(file.text, statements), TEAM_TABLES, 'a team gives no access: only the listed statements of the sync at sign-in and of the console’s store name the tables of teams, and nothing that resolves a principal or authorizes a read may');
    if (file.path === TEAM_STORE_PATH) report(file, file.text, BEYOND_THE_STORE, 'the console’s store of teams names no grant and no session and writes no account: a change of a team changes nobody’s access');
    if (!STORE_IMPORTERS.has(file.path)) report(file, file.text, STORE_IMPORT, 'only the wiring of sign-in imports the console’s store of teams');
    if (!MEMBER_USERS.has(file.path)) report(file, file.text, STORE_MEMBER, 'the store of teams is for the console’s list of teams alone: a team gives no access');
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
