import type { DirectoryUser } from '@neburyx/contracts';

export const USERS_COPY = {
  title: 'Users and source access',
  table: 'Users',
  loading: 'Loading users',
  noEmail: 'No email',
} as const;

const ROLES = { administrator: 'Administrator', investigator: 'Investigator', viewer: 'Viewer' } as const;
const STATUSES = { active: 'Active', disabled: 'Disabled' } as const;

export const roleName = (role: DirectoryUser['role']): string => (role === null ? 'No role' : ROLES[role]);
export const statusName = (status: DirectoryUser['status']): string => STATUSES[status];
