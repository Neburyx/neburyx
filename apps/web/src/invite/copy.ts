import type { OpenedInvite } from '@neburyx/contracts';
import { ACCOUNT_LINK_COPY } from '../account-link/copy.js';
import { ROLE_NAMES } from '../shell/person.js';

const ARTICLES: Readonly<Record<OpenedInvite['role'], string>> = { administrator: 'an', investigator: 'an', viewer: 'a' };
const asRole = (role: OpenedInvite['role']): string => `${ARTICLES[role]} ${ROLE_NAMES[role]}`;

export const INVITE_COPY = {
  ...ACCOUNT_LINK_COPY,
  title: (organization: string | null) => `Join ${organization ?? 'Neburyx'}`,
  invitedBy: ({ role, issuer }: Pick<OpenedInvite, 'role' | 'issuer'>) =>
    `${issuer === undefined ? 'You were invited' : `${issuer.name} (${ROLE_NAMES[issuer.role]}) invited you`} as ${asRole(role)}. This link works once and expires in 24 hours.`,
  passwordStep: 'Set a password',
  password: 'Password',
  passwordPlaceholder: 'At least 12 characters',
  repeat: 'Repeat password',
  rule: 'At least 12 characters. Longer is better; a phrase works well. It is checked against common passwords.',
  authenticatorStep: 'Set up your authenticator',
  scan: 'Scan the code, or type this key into your app.',
  confirmStep: 'Confirm',
  codeLabel: 'Code from your app',
  finish: 'Finish',
  readyTitle: 'Your account is ready',
  ready: 'Sign in with your new password and a code from your authenticator.',
  dead: 'This invite has expired or was already used. Ask your administrator for a new invite.',
  reopen: 'Open your invite link again to continue.',
} as const;
