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
  recorded: 'Creating and using the invite are recorded in the audit log.',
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
