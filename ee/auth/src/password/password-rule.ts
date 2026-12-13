const MIN_CODE_POINTS = 12;
const MAX_CODE_POINTS = 128;

export type PasswordProblem = 'password-too-short' | 'password-too-long' | 'password-too-common';

const comparable = (password: string): string => password.normalize('NFC').toLowerCase();

/** The list as shipped: one password on a line; only those long enough to pass the length rule are kept. */
export function commonPasswordsOf(text: string): ReadonlySet<string> {
  return new Set(text.split(/\r?\n/).map(comparable).filter((entry) => [...entry].length >= MIN_CODE_POINTS));
}

/** Why a password may not be chosen, or undefined when it may; nothing is cut short. */
export function passwordProblem(password: string, common: ReadonlySet<string>): PasswordProblem | undefined {
  const length = [...password.normalize('NFC')].length;
  if (length < MIN_CODE_POINTS) return 'password-too-short';
  if (length > MAX_CODE_POINTS) return 'password-too-long';
  return common.has(comparable(password)) ? 'password-too-common' : undefined;
}
