import type { OpenedInvite } from '@neburyx/contracts';
import { ROLE_NAMES } from '../shell/person.js';

const ARTICLES: Readonly<Record<OpenedInvite['role'], string>> = { administrator: 'an', investigator: 'an', viewer: 'a' };
const asRole = (role: OpenedInvite['role']): string => `${ARTICLES[role]} ${ROLE_NAMES[role]}`;

export const INVITE_COPY = {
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
  qrLabel: 'QR code of the authenticator key',
  confirmStep: 'Confirm',
  codeLabel: 'Code from your app',
  finish: 'Finish',
  readyTitle: 'Your account is ready',
  ready: 'Sign in with your new password and a code from your authenticator.',
  signIn: 'Sign in',
  dead: 'This invite has expired or was already used. Ask your administrator for a new invite.',
  reopen: 'Open your invite link again to continue.',
  timedOutTitle: 'This setup timed out.',
  timedOut: 'Scan the new code, then enter the newest code from your authenticator.',
  retry: 'Try again',
  passwordTooShort: 'The password must be at least 12 characters.',
  passwordTooLong: 'The password must be at most 128 characters.',
  passwordTooCommon: 'This password is too common. Choose another one.',
  passwordsDiffer: 'The two passwords do not match.',
  codeNotCorrect: 'That code is not correct. Enter the newest code from your authenticator.',
} as const;

/** The key as a person types it: in groups of four. */
export const groupedKey = (key: string): string => key.replace(/(.{4})(?=.)/g, '$1 ');
