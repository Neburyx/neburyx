/** What the pages of an invite link and of a recovery link say alike. */
export const ACCOUNT_LINK_COPY = {
  qrLabel: 'QR code of the authenticator key',
  signIn: 'Sign in',
  timedOutTitle: 'This setup timed out.',
  timedOut: 'Scan the new code, then enter the newest code from your authenticator.',
  retry: 'Try again',
  passwordTooShort: 'The password must be at least 12 characters.',
  passwordTooLong: 'The password must be at most 128 characters.',
  passwordTooCommon: 'This password is too common. Choose another one.',
  passwordsDiffer: 'The two passwords do not match.',
  codeNotCorrect: 'That code is not correct. Enter the newest code from your authenticator.',
} as const;

/** The line under the password field for each reason a password is refused. */
export const PASSWORD_PROBLEMS: Readonly<Record<string, string>> = {
  'password-too-short': ACCOUNT_LINK_COPY.passwordTooShort,
  'password-too-long': ACCOUNT_LINK_COPY.passwordTooLong,
  'password-too-common': ACCOUNT_LINK_COPY.passwordTooCommon,
};

/** The key as a person types it: in groups of four. */
export const groupedKey = (key: string): string => key.replace(/(.{4})(?=.)/g, '$1 ');
