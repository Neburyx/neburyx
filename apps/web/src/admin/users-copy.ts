import type { DirectorySource, DirectoryUser } from '@neburyx/contracts';

export const USERS_COPY = {
  title: 'Users and source access',
  table: 'Users',
  loading: 'Loading users',
  noEmail: 'No email',
  sourcesLine: 'Assigned sources lists the sources you can read.',
  noSources: '—',
  viewAccess: 'View access',
  close: 'Close',
  role: 'Role',
  assigned: 'Assigned sources',
  sensitive: 'View sensitive properties',
} as const;

export const PAGE_LINES = {
  sso: 'Roles and source grants. Identity and roles come from SSO.',
  user_based: 'Roles and source grants. People sign in with a password and a one-time code.',
} as const;

export const IDENTITY_LINES = {
  sso: 'Identity from SSO · read-only',
  user_based: 'User-based sign-in · read-only',
} as const;

const ROLES = { administrator: 'Administrator', investigator: 'Investigator', viewer: 'Viewer' } as const;
const STATUSES = { active: 'Active', disabled: 'Disabled' } as const;

export const roleName = (role: DirectoryUser['role']): string => (role === null ? 'No role' : ROLES[role]);
export const statusName = (status: DirectoryUser['status']): string => STATUSES[status];

/** Whether the person is shown sensitive properties of a source: the role decides before the grant does. */
export function sensitiveLine(role: DirectoryUser['role'], source: DirectorySource): string {
  if (role === 'administrator') return 'On · Administrator role';
  if (role === 'viewer') return 'Off · Restricted for Viewer role.';
  if (role === null) return 'Off · no role';
  return source.viewSensitive ? 'On · granted' : 'Off · not granted';
}
