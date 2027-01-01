export const INVITE_COPY = {
  open: 'Invite user',
  title: 'Invite user',
  intro: 'The person gets a one-time link. They set a password and an authenticator app themselves.',
  name: 'Name',
  email: 'Email',
  signInName: 'Sign-in name',
  role: 'Role',
  unique: 'Sign-in names are unique among active accounts.',
  create: 'Create invite',
  creating: 'Creating invite',
  cancel: 'Cancel',
  createdTitle: 'Invite created',
  link: 'One-time link',
  copy: 'Copy',
  copyLabel: 'Copy the link',
  recorded: 'You will see here when it is used. Creating and using the invite are recorded in the audit log.',
  done: 'Done',
} as const;

export const FIELD_PROBLEMS = {
  name: 'Enter a name of 200 characters or fewer.',
  email: 'Enter an email address.',
  signInName: 'Use 3 to 64 letters, digits, dots, hyphens, underscores or @ signs.',
  role: 'Choose a role.',
} as const;

export const sendIt = (name: string): string => `Send this link to ${name} yourself, by a channel you trust. This app does not email it.`;
export const linkWarning = (expires: string): string => `Whoever holds this link can set up the account, so treat it like a password. It works once and expires in 24 hours (${expires} UTC). It will not be shown again.`;

export const COPY_BY_HAND = 'Select the link and copy it by hand.';

/** A create whose answer did not come: the invite may be there all the same. */
export const MAYBE_INVITED = 'No answer came back, so the invite may exist. Check Pending invites and revoke it before you invite this person again.';

export const PENDING_COPY = {
  refresh: 'Refresh invites',
  refreshFailed: 'Could not refresh the invites. ',
  views: 'Accounts and invites',
  tab: 'Pending invites',
  columns: ['Email', 'Role', 'Sent by', 'Expires (UTC)', 'Used (UTC)'],
  state: 'State',
  revoke: 'Revoke',
  revokeTitle: 'Revoke invite',
  revokeAsk: 'Revoke this invite?',
  revoking: 'Revoking',
  revokeRecorded: 'This action is recorded in the audit log.',
  revokeEffect: (who: string) => `The invite link for ${who} stops working.`,
  revoked: (who: string) => `The invite for ${who} was revoked.`,
  unanswered: 'No answer came back. The list is read again.',
  host: 'Host command',
  expired: 'Expired',
  unused: 'Not used',
  used: 'Used',
  none: 'No invites in the last 30 days.',
  older: 'This list shows the invites of the last 30 days.',
  links: 'Reset links (password and authenticator) last 72 hours; only one can be active for a person at a time. They are listed in the audit log.',
  loading: 'Loading invites',
  changed: 'This list changed. Start again from the newest invites.',
} as const;
