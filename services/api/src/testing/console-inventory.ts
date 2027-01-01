import { WRITABLE_SETTING_KEYS } from '../settings/keys.js';
import type { Sent } from './installation.js';

/** What the operations are sent against, read afresh before each one: another person's account, an open invite, a team, an account that can take over investigations, that person's investigation and an audit export of the caller. */
export interface ConsoleTargets {
  readonly accountId: string;
  readonly accountVersion: number;
  readonly grantsVersion: number;
  readonly inviteId: string;
  /** A team of this deployment, its version and one of its members. */
  readonly teamId: string;
  readonly teamVersion: number;
  readonly memberId: string;
  /** An account that can take over another's investigations. */
  readonly recipientId: string;
  readonly investigationId: string;
  readonly exportId: string;
  /** A day the trail holds, as `yyyy-mm-dd`. */
  readonly today: string;
}

/** One thing only an Administrator may do. */
export interface ConsoleOperation {
  readonly name: string;
  /** As `ROUTE_RULES` names the route. */
  readonly route: string;
  readonly sent: (at: ConsoleTargets) => Sent;
  /** What an Administrator is answered in each sign-in mode. */
  readonly administrator: { readonly user_based: number; readonly sso: number };
  /** What anyone else with a role is answered. */
  readonly refused: 403 | 404;
  /**
   * For an operation that stores something: the test, as `file :: title`, of an Administrator demoted while the change waited, or why there is nothing to wait for.
   */
  readonly waits?: { readonly test: string } | { readonly none: string };
}

const get = (url: string): Sent => ({ method: 'GET', url });
const both = (status: number) => ({ user_based: status, sso: status });
/** Accounts and invites are the provider's under single sign-on. */
const localOnly = (status: number) => ({ user_based: status, sso: 404 });

/** A value of each setting other than the one in force while nothing is saved, so that the change is written. */
const SETTING_VALUES: Readonly<Record<(typeof WRITABLE_SETTING_KEYS)[number], boolean | number | string>> = {
  'features.ask': false,
  'features.summary': false,
  'features.assistant': false,
  'retention.audit_days': 400,
  'retention.exports_days': 10,
  'retention.deleted_investigations_days': 10,
  'retention.assistant_threads': 'keep',
};

const IDENTITY = 'services/api/src/identity';
const waitsIn = (file: string, title: string) => ({ test: `${IDENTITY}/${file} :: ${title}` });
const CONSOLE = 'console-refusals.integration.test.ts';
const STILL_ADMINISTRATOR = waitsIn(CONSOLE, 'is not made for one demoted while it waited: %s');

/**
 * Every operation of the console. The authorization suite fails when a route of the console is not here, and `console-refusals.integration.test.ts` refuses each to everyone but an Administrator.
 * In the order an Administrator can do them all one after another.
 */
export const CONSOLE_OPERATIONS: readonly ConsoleOperation[] = [
  { name: 'read the overview', route: 'GET /v1/admin/overview', sent: () => get('/v1/admin/overview'), administrator: both(200), refused: 403 },
  { name: 'list the sources', route: 'GET /v1/admin/sources', sent: () => get('/v1/admin/sources'), administrator: both(200), refused: 403 },
  { name: 'list the audit log', route: 'GET /v1/admin/audit', sent: (at) => get(`/v1/admin/audit?from=${at.today}&to=${at.today}`), administrator: both(200), refused: 403 },
  {
    name: 'export the audit log',
    route: 'POST /v1/admin/audit/exports',
    sent: (at) => ({ method: 'POST', url: '/v1/admin/audit/exports', payload: { from: at.today, to: at.today }, headers: { 'idempotency-key': 'console-inventory' } }),
    administrator: both(201),
    refused: 403,
    waits: waitsIn(CONSOLE, 'makes no audit export for one demoted while it waited'),
  },
  { name: 'read the record of an audit export', route: 'GET /v1/exports/:id', sent: (at) => get(`/v1/exports/${at.exportId}`), administrator: both(200), refused: 404 },
  { name: 'download an audit export', route: 'GET /v1/exports/:id/download', sent: (at) => get(`/v1/exports/${at.exportId}/download`), administrator: both(200), refused: 404 },
  { name: 'read the AI data policy', route: 'GET /v1/admin/ai-data', sent: () => get('/v1/admin/ai-data'), administrator: both(200), refused: 403 },
  {
    name: 'test the model connection',
    route: 'POST /v1/admin/ai-data/connection-test',
    sent: () => ({ method: 'POST', url: '/v1/admin/ai-data/connection-test' }),
    administrator: both(200),
    refused: 403,
    waits: { none: 'it asks the configured model and stores nothing but its own record' },
  },
  { name: 'read the settings', route: 'GET /v1/admin/settings', sent: () => get('/v1/admin/settings'), administrator: both(200), refused: 403 },
  ...WRITABLE_SETTING_KEYS.map(
    (key): ConsoleOperation => ({
      name: `change the setting ${key}`,
      route: 'PUT /v1/admin/settings/:key',
      sent: () => ({ method: 'PUT', url: `/v1/admin/settings/${key}`, payload: { value: SETTING_VALUES[key], expectedVersion: 1 } }),
      administrator: both(200),
      refused: 403,
      waits: waitsIn('admin-settings.integration.test.ts', 'is refused when the person changed while it was being made, in %s'),
    }),
  ),
  { name: 'read the query budgets', route: 'GET /v1/admin/policies/limits', sent: () => get('/v1/admin/policies/limits?sourceId=demo'), administrator: both(200), refused: 403 },
  {
    name: 'save the query budgets',
    route: 'PUT /v1/admin/policies/limits',
    sent: () => ({ method: 'PUT', url: '/v1/admin/policies/limits', payload: { sourceId: 'demo', limits: { maxHops: 2 }, expectedVersion: 0 } }),
    administrator: both(200),
    refused: 403,
    waits: waitsIn(CONSOLE, 'saves no query budget for one demoted while the save waited'),
  },
  { name: 'list the users', route: 'GET /v1/admin/users', sent: () => get('/v1/admin/users'), administrator: both(200), refused: 403 },
  { name: 'read a person’s grants', route: 'GET /v1/admin/users/:id/grants', sent: (at) => get(`/v1/admin/users/${at.accountId}/grants`), administrator: both(200), refused: 403 },
  {
    name: 'save a person’s grants',
    route: 'PUT /v1/admin/users/:id/grants',
    sent: (at) => ({ method: 'PUT', url: `/v1/admin/users/${at.accountId}/grants`, payload: { expectedVersion: at.grantsVersion, changes: [{ sourceId: 'demo', held: true, sensitive: true }] } }),
    administrator: both(200),
    refused: 403,
    waits: waitsIn('person-grants.integration.test.ts', 'looks at the caller again under the lock, and changes nothing for one demoted while the save waited'),
  },
  { name: 'list the invites', route: 'GET /v1/admin/invites', sent: () => get('/v1/admin/invites'), administrator: localOnly(200), refused: 403 },
  {
    name: 'invite a person',
    route: 'POST /v1/admin/users',
    sent: () => ({ method: 'POST', url: '/v1/admin/users', payload: { name: 'Console Example', email: 'console@example.test', signInName: 'console.example', role: 'viewer' } }),
    administrator: localOnly(200),
    refused: 403,
    waits: waitsIn('admin-continuity.integration.test.ts', 'is refused or revoked, and never left open'),
  },
  {
    name: 'revoke an invite',
    route: 'DELETE /v1/admin/invites/:id',
    sent: (at) => ({ method: 'DELETE', url: `/v1/admin/invites/${at.inviteId}` }),
    administrator: localOnly(204),
    refused: 403,
    waits: waitsIn(CONSOLE, 'revokes no invite for one demoted while the revocation waited'),
  },
  {
    name: 'change a person’s role',
    route: 'PUT /v1/admin/users/:id/role',
    sent: (at) => ({ method: 'PUT', url: `/v1/admin/users/${at.accountId}/role`, payload: { role: 'viewer', expectedVersion: at.accountVersion } }),
    administrator: localOnly(200),
    refused: 403,
    waits: waitsIn('admin-roles.integration.test.ts', 'looks at the caller again under the lock, and changes nothing for one demoted while the change waited'),
  },
  {
    name: 'issue a password reset link',
    route: 'POST /v1/admin/users/:id/reset-password',
    sent: (at) => ({ method: 'POST', url: `/v1/admin/users/${at.accountId}/reset-password`, payload: {} }),
    administrator: localOnly(200),
    refused: 403,
    waits: STILL_ADMINISTRATOR,
  },
  {
    name: 'issue an authenticator reset link',
    route: 'POST /v1/admin/users/:id/reset-mfa',
    sent: (at) => ({ method: 'POST', url: `/v1/admin/users/${at.accountId}/reset-mfa`, payload: {} }),
    administrator: localOnly(200),
    refused: 403,
    waits: STILL_ADMINISTRATOR,
  },
  {
    name: 'disable a person',
    route: 'POST /v1/admin/users/:id/disable',
    sent: (at) => ({ method: 'POST', url: `/v1/admin/users/${at.accountId}/disable`, payload: { expectedVersion: at.accountVersion } }),
    administrator: localOnly(200),
    refused: 403,
    waits: waitsIn('admin-status.integration.test.ts', 'looks at the caller again under the lock, and changes nothing for one demoted while the change waited'),
  },
  {
    name: 'move a disabled person’s investigations',
    route: 'POST /v1/admin/users/:id/transfer-investigations',
    sent: (at) => ({ method: 'POST', url: `/v1/admin/users/${at.accountId}/transfer-investigations`, payload: { toUserId: at.recipientId, expectedVersion: at.accountVersion } }),
    administrator: localOnly(200),
    refused: 403,
    waits: waitsIn(CONSOLE, 'moves no investigations for one demoted while the transfer waited'),
  },
  {
    name: 'enable a person',
    route: 'POST /v1/admin/users/:id/enable',
    sent: (at) => ({ method: 'POST', url: `/v1/admin/users/${at.accountId}/enable`, payload: { expectedVersion: at.accountVersion } }),
    administrator: localOnly(200),
    refused: 403,
    waits: waitsIn(CONSOLE, 'enables nobody for one demoted while the change waited'),
  },
  { name: 'list the teams', route: 'GET /v1/admin/teams', sent: () => get('/v1/admin/teams'), administrator: both(200), refused: 403 },
  { name: 'list the members of a team', route: 'GET /v1/admin/teams/:id/members', sent: (at) => get(`/v1/admin/teams/${at.teamId}/members`), administrator: both(200), refused: 403 },
  {
    name: 'create a team',
    route: 'POST /v1/admin/teams',
    sent: () => ({ method: 'POST', url: '/v1/admin/teams', payload: { name: 'Console Team' } }),
    administrator: localOnly(200),
    refused: 403,
    waits: STILL_ADMINISTRATOR,
  },
  {
    name: 'rename a team',
    route: 'PUT /v1/admin/teams/:id',
    sent: (at) => ({ method: 'PUT', url: `/v1/admin/teams/${at.teamId}`, payload: { name: 'Console Team Renamed', expectedVersion: at.teamVersion } }),
    administrator: localOnly(200),
    refused: 403,
    waits: STILL_ADMINISTRATOR,
  },
  {
    name: 'add a team member',
    route: 'POST /v1/admin/teams/:id/members',
    sent: (at) => ({ method: 'POST', url: `/v1/admin/teams/${at.teamId}/members`, payload: { userId: at.accountId, expectedVersion: at.teamVersion } }),
    administrator: localOnly(200),
    refused: 403,
    waits: STILL_ADMINISTRATOR,
  },
  {
    name: 'remove a team member',
    route: 'DELETE /v1/admin/teams/:id/members/:userId',
    sent: (at) => ({ method: 'DELETE', url: `/v1/admin/teams/${at.teamId}/members/${at.memberId}`, headers: { 'if-match': `"${at.teamVersion}"` } }),
    administrator: localOnly(204),
    refused: 403,
    waits: STILL_ADMINISTRATOR,
  },
  {
    name: 'delete a team',
    route: 'DELETE /v1/admin/teams/:id',
    sent: (at) => ({ method: 'DELETE', url: `/v1/admin/teams/${at.teamId}`, headers: { 'if-match': `"${at.teamVersion}"` } }),
    administrator: localOnly(204),
    refused: 403,
    waits: STILL_ADMINISTRATOR,
  },
  { name: 'list everyone’s investigations', route: 'GET /v1/investigations', sent: () => get('/v1/investigations?oversight=true'), administrator: both(200), refused: 403 },
  { name: 'open another person’s investigation', route: 'GET /v1/investigations/:id/oversight', sent: (at) => get(`/v1/investigations/${at.investigationId}/oversight`), administrator: both(200), refused: 403 },
];
