import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { checkTeamTables, TEAM_TABLE_SCAN_ROOTS } from './team-tables.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const check = (text: string, path: string) => checkTeamTables([{ path, text }]);

describe('the tables of teams named outside the sync', () => {
  it.each([
    'SELECT team_id FROM team_members WHERE user_id = $1',
    'SELECT 1 FROM teams WHERE id = $1',
    'select * from users u join public.teams t on true',
    'UPDATE "teams" SET name = $1',
    "db.selectFrom('teams').selectAll()",
    "query.innerJoin('team_members', 'a', 'b')",
    "db.selectFrom('public.teams as t')",
    'query.leftJoin("public.teams", "a", "b")',
    'DELETE FROM users u USING teams t WHERE t.id = u.id',
    'SELECT 1 FROM ONLY public.teams',
    "db.selectFrom(['public.teams as t'])",
    "db.selectFrom(['users', 'teams'])",
    'TABLE public.teams',
    'SELECT * FROM users, teams',
    'SELECT * FROM users u, sessions AS s, public.teams t',
  ])('reports %s', (text) => {
    for (const path of ['services/api/src/identity/request-principal.ts', 'services/api/src/gate/gate.ts', 'ee/auth/src/sessions/store.ts']) expect(check(text, path)).toMatchObject([{ rule: 'team-tables', file: path, line: 1 }]);
  });

  const sync = () => loadTree(repoRoot, { include: ['ee/auth/src/sso'] }).find((file) => file.path === 'ee/auth/src/sso/teams.ts')?.text ?? '';

  it.each([
    'SELECT team_id FROM team_members WHERE user_id = $1',
    'SELECT 1 FROM ONLY public.teams',
    'SELECT u.id FROM users u JOIN team_members m ON m.user_id = u.id',
    'DELETE FROM users u USING teams t WHERE t.id = u.id RETURNING u.id',
    'UPDATE team_members SET synced_at = now() RETURNING team_id',
    "db.selectFrom(['public.team_members as m'])",
  ])('reports a reader added beside the sync: %s', (text) => {
    expect(check(`${sync()}\nexport const reader = \`${text}\`;\n`, 'ee/auth/src/sso/teams.ts').length).toBeGreaterThan(0);
  });

  it('reports a statement of the sync that was added to', () => {
    const added = sync().replace('AND m.team_id <> ALL ($2::uuid[])', 'AND m.team_id <> ALL ($2::uuid[]) RETURNING t.name');

    expect(added).not.toBe(sync());
    expect(check(added, 'ee/auth/src/sso/teams.ts').length).toBeGreaterThan(0);
  });

  it('reports a statement of the sync with more joined to it', () => {
    const joined = sync().replace("AND (synced_at IS NULL OR synced_at < now())'", "AND (synced_at IS NULL OR synced_at < now())' + ' RETURNING team_id'");

    expect(joined).not.toBe(sync());
    expect(check(joined, 'ee/auth/src/sso/teams.ts').length).toBeGreaterThan(0);
  });

  it.each([
    ['in brackets', "(SYNC) + ' RETURNING team_id'"],
    ['twice in brackets', "((SYNC)) + ' RETURNING team_id'"],
    ['before it', "'WITH x AS (SELECT 1) ' + SYNC"],
  ])('reports a statement joined %s', (_, expression) => {
    const literal = "'UPDATE team_members SET synced_at = now() WHERE user_id = $2 AND team_id = ANY ($1::uuid[]) AND (synced_at IS NULL OR synced_at < now())'";
    const joined = sync().replace(literal, () => expression.replace('SYNC', () => literal));

    expect(joined).not.toBe(sync());
    expect(check(joined, 'ee/auth/src/sso/teams.ts').length).toBeGreaterThan(0);
  });

  it('accepts a statement of the sync in brackets', () => {
    expect(check("client.query(('DELETE FROM team_members m USING teams t WHERE t.id = m.team_id AND t.origin = \\'sso\\' AND m.user_id = $1 AND m.team_id <> ALL ($2::uuid[])'), []);", 'ee/auth/src/sso/teams.ts')).toEqual([]);
  });

  it('accepts the sync as it is, the tests and words that name no table', () => {
    expect(sync()).toContain('INSERT INTO teams');
    expect(check(sync(), 'ee/auth/src/sso/teams.ts')).toEqual([]);
    expect(check('SELECT * FROM team_members', 'services/api/src/identity/sso-sign-in.integration.test.ts')).toEqual([]);
    expect(check("const teams = 'the teams of an investigation'; syncTeams(client);", 'ee/auth/src/sso/routes.ts')).toEqual([]);
  });
});

describe('the console’s store of teams', () => {
  const path = 'ee/auth/src/teams/console-teams.ts';
  const store = () => loadTree(repoRoot, { include: ['ee/auth/src/teams'] }).find((file) => file.path === path)?.text ?? '';

  it('is accepted as it is', () => {
    expect(store()).toContain('FROM teams t');
    expect(check(store(), path)).toEqual([]);
  });

  it.each([
    'SELECT user_id FROM team_members',
    'SELECT source_id FROM source_grants',
    'SELECT 1 FROM sessions',
    'UPDATE users SET role = $1',
    'INSERT INTO public.users (id) VALUES ($1)',
    'DELETE FROM users WHERE id = $1',
  ])('reports a statement added to it: %s', (text) => {
    expect(check(`${store()}\nexport const added = \`${text}\`;\n`, path).length).toBeGreaterThan(0);
  });

  it('reports its statement changed', () => {
    const changed = store().replace('ORDER BY page.name, page.id', 'ORDER BY page.name');

    expect(changed).not.toBe(store());
    expect(check(changed, path).length).toBeGreaterThan(0);
  });

  it('accepts a read of an account and a lock on it', () => {
    expect(check("client.query('SELECT role FROM users WHERE id = $1 FOR UPDATE', []);", path)).toEqual([]);
  });

  it.each(['services/api/src/identity/request-principal.ts', 'services/api/src/gate/gate.ts', 'ee/policy/src/policy.ts'])('reports %s importing it or naming its member', (file) => {
    expect(check("import { createConsoleTeams } from '../../ee/auth/src/teams/console-teams.js';", file)).toMatchObject([{ rule: 'team-tables', file }]);
    expect(check("const store = await import('./console-teams');", file)).toMatchObject([{ rule: 'team-tables', file }]);
    expect(check('const teams = extension.consoleTeams?.();', file)).toMatchObject([{ rule: 'team-tables', file }]);
  });

  it('lets the wiring import it and the console name its member', () => {
    expect(check("import { createConsoleTeams } from './teams/console-teams.js';\nexport const extension = { consoleTeams: () => createConsoleTeams };", 'ee/auth/src/identity.ts')).toEqual([]);
    expect(check('teamPage({ teams: options.identity?.consoleTeams });', 'services/api/src/app.ts')).toEqual([]);
  });
});

describe('the repository', () => {
  it('names the tables of teams in the sync and the console’s store alone', () => {
    const files = loadTree(repoRoot, { include: TEAM_TABLE_SCAN_ROOTS });
    expect(files.length).toBeGreaterThan(100);
    expect(formatViolations(checkTeamTables(files))).toBe('');
  });
});
