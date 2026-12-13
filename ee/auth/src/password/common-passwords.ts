import { readFileSync } from 'node:fs';
import { commonPasswordsOf } from './password-rule.js';

const SHIPPED = new URL('../../data/common-passwords.txt', import.meta.url);

/** The list the rule refuses from. A missing or empty list throws: no password is judged without it. */
export function loadCommonPasswords(file: URL = SHIPPED): ReadonlySet<string> {
  const common = commonPasswordsOf(readFileSync(file, 'utf8'));
  if (common.size === 0) throw new Error('the list of common passwords is empty');
  return common;
}
