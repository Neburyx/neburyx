const out = (name: string): string => `${name} will be signed out now, and any lockout is cleared.`;

export const RECOVERY_COPY = {
  confirm: 'Issue link',
  busy: 'Issuing',
  recorded: 'Issuing and using the link are recorded in the audit log.',
  done: 'Done',
  password_reset: {
    item: 'Issue password-reset link',
    title: 'Issue a password-reset link?',
    lines: (name: string): readonly string[] => [out(name), 'You get a one-time link to send them yourself. It works once and expires in 72 hours. A new link replaces any earlier one. They need their current authenticator code to use it.'],
    made: 'Password-reset link issued',
    warning: (expires: string): string => `Whoever holds this link can try to set a new password, so treat it like a password. It works once and expires in 72 hours (${expires} UTC). It will not be shown again.`,
    unknown: (name: string): string => `Whether a password-reset link was made for ${name} is not known here. Issuing again replaces it.`,
  },
  mfa_reset: {
    item: 'Issue authenticator-reset link',
    title: 'Issue an authenticator-reset link?',
    lines: (name: string): readonly string[] => [out(name), 'The link works once and expires in 72 hours. A new link replaces any earlier one. They need their current password to use it, then set up a new authenticator. The old one stops working.'],
    made: 'Authenticator-reset link issued',
    warning: (expires: string): string => `Whoever holds this link can try to set up a new authenticator, so treat it like a password. It works once and expires in 72 hours (${expires} UTC). It will not be shown again.`,
    unknown: (name: string): string => `Whether an authenticator-reset link was made for ${name} is not known here. Issuing again replaces it.`,
  },
} as const;
