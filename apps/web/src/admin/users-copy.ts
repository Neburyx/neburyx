import type { DirectorySource, DirectoryUser } from '@neburyx/contracts';

export const USERS_COPY = {
  title: 'Users and source access',
  table: 'Users',
  loading: 'Loading users',
  noEmail: 'No email',
  sourcesLine: 'Assigned sources lists the sources you can read.',
  noSources: '—',
  never: 'Never',
  refresh: 'Refresh users',
  refreshing: 'Showing the last answer while refreshing',
  refreshFailed: 'Could not refresh the users.',
  listChanged: 'The list of users changed. Start it again to see it as it is now.',
  startAgain: 'Start list again',
  previous: 'Previous',
  next: 'Next',
  pages: 'Pages of users',
  breakGlass: 'Break-glass',
  breakGlassLine: 'Local account · break-glass',
  notEditable: 'Not editable',
  userBased: 'User-based sign-in',
  permissions: 'Role permissions',
  permissionsNote: 'Source grants further constrain each role. Sensitive properties require an explicit grant for Investigators.',
  permission: 'Permission',
  explicitGrant: 'Explicit grant',
  held: 'Yes',
  notHeld: 'No',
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
  sso: 'Identity and role from SSO · read-only',
  user_based: 'User-based sign-in · read-only',
} as const;

const ROLES = { administrator: 'Administrator', investigator: 'Investigator', viewer: 'Viewer' } as const;
const STATUSES = { active: 'Active', locked: 'Locked', disabled: 'Disabled' } as const;

export const PERMISSION_NAMES = { explore: 'Explore', save: 'Save', export: 'Export', viewSensitive: 'View sensitive properties', manageUsers: 'Manage users' } as const;

export const roleName = (role: DirectoryUser['role']): string => (role === null ? 'No role' : ROLES[role]);
export type ShownStatus = keyof typeof STATUSES;
/** A lock is not a stored status: an active account that is locked reads Locked, and a disabled one Disabled. */
export const shownStatus = (user: Pick<DirectoryUser, 'status' | 'locked'>): ShownStatus => (user.status === 'active' && user.locked ? 'locked' : user.status);
export const statusName = (status: ShownStatus): string => STATUSES[status];

/** Whether the person is shown sensitive properties of a source: the role decides before the grant does. */
export function sensitiveLine(role: DirectoryUser['role'], source: DirectorySource): string {
  if (role === 'administrator') return 'On · Administrator role';
  if (role === 'viewer') return 'Off · Restricted for Viewer role.';
  if (role === null) return 'Off · no role';
  return source.viewSensitive ? 'On · granted' : 'Off · not granted';
}
