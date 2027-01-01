import type { Case, Edit, Mutant } from './types.ts';

// The mutants of the console: one for each place the product asks whether the person is an Administrator, and, where a second check stands behind the first, one that takes out both.

const MATRIX = 'services/api/src/identity/console-refusals.integration.test.ts';

const refusedToViewers = (failure: string): Case => ({
  path: 'console',
  file: MATRIX,
  suite: 'the console’s operations',
  title: 'are each refused to a Viewer and to an Investigator in user_based, with nothing changed',
  declared: 'are each refused to a Viewer and to an Investigator in %s, with nothing changed',
  failure,
});

const waited = (title: string, failure: string): Case => ({ path: 'console', file: MATRIX, suite: 'a change of the console that waits while its maker is demoted', title, failure });

const neverMade = (failure: string): Case => ({
  path: 'console',
  file: 'services/api/src/audit/admin-export.test.ts',
  suite: 'the record of an audit export that is no longer a file',
  title: 'is refused to a maker who is no longer an Administrator, and recorded, where it is never made',
  declared: 'is refused to a maker who is no longer an Administrator, and recorded, where it is %s',
  failure,
});

const TEAMS = 'ee/auth/src/teams/console-teams.ts';
const TEAM_STORE = { file: TEAMS, find: "return actor?.status === 'active' && actor.role === 'administrator';", replace: "return actor?.status === 'active';" };
const MEMBER_STORE = { file: TEAMS, find: "actor?.status === 'active' && actor.role === 'administrator' ? { person", replace: "actor?.status === 'active' ? { person" };
const RECOVERY_STORE = { file: 'ee/auth/src/recovery/issue.ts', find: "AND status = 'active' AND role = 'administrator'", replace: "AND status = 'active'" };

const CHECK = 'await requireAdministrator({ policy: seams.policy, refusalAudit: seams.audit, logger: options.logger }, { principal, traceId: request.id, action });';

/** The check of one route of `app.ts`, told apart from the same line of another by what follows it. */
const routeCheck = (after: string, indent = '    '): Edit => ({ file: 'services/api/src/app.ts', find: `${indent}${CHECK}\n${after}`, replace: after });

const SHARED_ROUTE_CHECK = routeCheck('    return principal;\n');
const ACCOUNT_STORE: Edit = { file: 'ee/auth/src/accounts/account-changes.ts', find: "actor?.status === 'active' && actor.role === 'administrator' ? locked", replace: "actor?.status === 'active' ? locked" };
const GRANT_STORE: Edit = { file: 'ee/policy/src/grants/store.ts', find: "if (actor?.status !== 'active' || actor.role !== 'administrator') return refused('not-allowed');", replace: "if (actor?.status !== 'active') return refused('not-allowed');" };
const HELD_ADMINISTRATOR = `"SELECT 1 FROM users WHERE id = $1 AND status = 'active' AND role = 'administrator' FOR SHARE"`;
const STILL_ACTIVE = `"SELECT 1 FROM users WHERE id = $1 AND status = 'active' FOR SHARE"`;
const INVITE_STORE: Edit = { file: 'ee/auth/src/invites/issue.ts', find: HELD_ADMINISTRATOR, replace: STILL_ACTIVE };
const REVOKE_STORE: Edit = { file: 'ee/auth/src/invites/revoke.ts', find: HELD_ADMINISTRATOR, replace: STILL_ACTIVE };
const EXPORT_SCOPE: Edit = { file: 'services/api/src/audit/admin-export.ts', find: "  if (principal.role !== 'administrator') return 'no';\n", replace: '' };
const LOOK_AGAIN: Edit = { file: 'services/api/src/app.ts', find: 'const beforeWriteOf = (request: FastifyRequest) => (): Promise<void> => release.of(request).confirm();', replace: 'const beforeWriteOf = (_request: FastifyRequest) => (): Promise<void> => Promise.resolve();' };


export const consoleMutants: readonly Mutant[] = [
  {
    id: 'the-console-check-lets-any-role-through',
    edits: [{ file: 'services/api/src/investigations/oversight-list.ts', find: "if (decision.allowed && principal.role === 'administrator') return;", replace: 'if (decision.allowed) return;' }],
    cases: [refusedToViewers('let through: read the overview 200; list the sources 200; list the audit log 200;')],
  },
  { id: 'sources-page-asks-for-no-administrator', edits: [routeCheck('    const query = adminSourcesQuerySchema')], cases: [refusedToViewers('let through: list the sources 200')] },
  { id: 'audit-list-asks-for-no-administrator', edits: [routeCheck('    const query = adminAuditQuerySchema')], cases: [refusedToViewers('let through: list the audit log 200')] },
  { id: 'audit-export-route-asks-for-no-administrator', edits: [routeCheck('      const body = adminAuditExportRequestSchema', '      ')], cases: [refusedToViewers('let through: export the audit log 409')] },
  { id: 'overview-asks-for-no-administrator', edits: [routeCheck('    return adminOverview(')], cases: [refusedToViewers('let through: read the overview 200')] },
  { id: 'users-page-asks-for-no-administrator', edits: [routeCheck('    // the sources of the Sources page')], cases: [refusedToViewers('let through: list the users 200')] },
  { id: 'accounts-grants-and-invites-ask-for-no-administrator', edits: [SHARED_ROUTE_CHECK], cases: [refusedToViewers('let through: read a person’s grants 200; list the invites 200:')] },
  {
    id: 'settings-and-ai-data-ask-for-no-administrator',
    edits: [{ file: 'services/api/src/settings/routes.ts', find: '  await requireAdministrator({ policy: deps.seams.policy, refusalAudit: deps.seams.audit, logger: deps.logger }, { principal, traceId: request.id, action: ACTION });\n', replace: '' }],
    cases: [refusedToViewers('let through: read the AI data policy 200; test the model connection 200; read the settings 200;')],
  },
  {
    id: 'query-budgets-ask-for-no-administrator',
    edits: [{ file: 'services/api/src/registry/admin-limits.ts', find: 'await requireAdministrator(', replace: 'void (' }],
    cases: [refusedToViewers('let through: read the query budgets 200; save the query budgets 200')],
  },
  {
    id: 'oversight-list-asks-for-no-administrator',
    edits: [{ file: 'services/api/src/investigations/oversight-list.ts', find: '    await requireAdministrator(deps, { principal, traceId, action: OVERSIGHT_LIST_ACTION });\n', replace: '' }],
    cases: [refusedToViewers('let through: list everyone’s investigations 200')],
  },
  {
    id: 'oversight-open-asks-for-no-administrator',
    edits: [{ file: 'services/api/src/investigations/oversight-open.ts', find: '    await requireAdministrator(deps, { principal, traceId, action: OVERSIGHT_OPEN_ACTION });\n', replace: '' }],
    cases: [refusedToViewers('let through: open another person’s investigation 404')],
  },
  // a check behind the route's: taken out together with it, the write goes through
  { id: 'no-administrator-for-an-account-change', edits: [SHARED_ROUTE_CHECK, ACCOUNT_STORE], cases: [refusedToViewers('let through: read a person’s grants 200; list the invites 200; change a person’s role 200')] },
  { id: 'no-administrator-for-a-save-of-grants', edits: [SHARED_ROUTE_CHECK, GRANT_STORE], cases: [refusedToViewers('let through: read a person’s grants 200; save a person’s grants 200; list the invites 200')] },
  { id: 'no-administrator-for-an-invite', edits: [SHARED_ROUTE_CHECK, INVITE_STORE], cases: [refusedToViewers('let through: read a person’s grants 200; list the invites 200; invite a person 200')] },
  { id: 'no-administrator-for-a-revocation', edits: [SHARED_ROUTE_CHECK, REVOKE_STORE], cases: [refusedToViewers('let through: read a person’s grants 200; list the invites 200; revoke an invite 204')] },
  { id: 'no-administrator-for-an-audit-export', edits: [routeCheck('      const body = adminAuditExportRequestSchema', '      '), EXPORT_SCOPE], cases: [refusedToViewers('let through: export the audit log 201')] },
  { id: 'revocation-store-takes-anyone-active', edits: [REVOKE_STORE], cases: [waited('revokes no invite for one demoted while the revocation waited', 'expected [ 409, false ] to deeply equal [ 403, true ]')] },
  {
    id: 'changes-do-not-look-at-the-person-again',
    edits: [LOOK_AGAIN],
    cases: [waited('saves no query budget for one demoted while the save waited', "expected [ { '?column?': 1 } ] to deeply equal []"), waited('keeps the chats for one demoted while the rule that removes them waited', "expected [] to deeply equal [ { id: '")],
  },
  { id: 'nothing-looks-again-before-an-account-change', edits: [LOOK_AGAIN, ACCOUNT_STORE], cases: [waited('enables nobody for one demoted while the change waited', "expected [ { status: 'active' } ] to deeply equal")] },
  { id: 'nothing-looks-again-before-a-transfer', edits: [LOOK_AGAIN, ACCOUNT_STORE], cases: [waited('moves no investigations for one demoted while the transfer waited', 'no investigation is moved')] },
  { id: 'nothing-looks-again-before-an-audit-export', edits: [LOOK_AGAIN, EXPORT_SCOPE], cases: [waited('makes no audit export for one demoted while it waited', 'to have a length of 1 but got 2')] },
  {
    id: 'record-of-an-export-never-made-asks-for-no-administrator',
    edits: [{ file: 'services/api/src/exports/export-service.ts', find: " && call.principal.role === 'administrator';", replace: ';' }],
    cases: [neverMade("to match object { code: 'ACCESS_DENIED'")],
  },
  {
    id: 'record-of-an-export-with-no-file-asks-for-no-administrator',
    edits: [{ file: 'services/api/src/audit/admin-export.ts', find: "principal.role !== 'administrator' ? 'no' : held === undefined", replace: 'held === undefined' }],
    cases: [neverMade("action: 'audit.export.download', result: 'refused'")],
  },
  {
    id: 'invite-store-asks-for-no-administrator',
    edits: [INVITE_STORE],
    cases: [
      {
        path: 'console',
        file: 'services/api/src/identity/user-invites.integration.test.ts',
        suite: 'an invite made in the console',
        title: 'stores nothing when the caller is demoted while the request runs',
        failure: 'AssertionError: {"error":{"code":"CONFLICT","message":"Your access changed',
      },
    ],
  },
  { id: 'no-administrator-for-a-team', edits: [SHARED_ROUTE_CHECK, TEAM_STORE], cases: [refusedToViewers('let through: read a person’s grants 200; list the invites 200; create a team 200; rename a team 200')] },
  { id: 'no-administrator-for-a-team-member', edits: [SHARED_ROUTE_CHECK, MEMBER_STORE], cases: [refusedToViewers('let through: read a person’s grants 200; list the invites 200; add a team member 200')] },
  { id: 'no-administrator-for-a-recovery-link', edits: [SHARED_ROUTE_CHECK, RECOVERY_STORE], cases: [refusedToViewers('let through: read a person’s grants 200; list the invites 200; issue a password reset link 200; issue an authenticator reset link 200')] },
];
