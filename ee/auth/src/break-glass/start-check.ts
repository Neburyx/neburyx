import type pg from 'pg';
import { openSecret } from '../authenticator/secret-box.js';

/** Why a start with single sign-on cannot keep the break-glass account that the database holds; no sentence holds a value. */
export async function breakGlassStartProblems(pool: pg.Pool, totpKey: Buffer | undefined): Promise<readonly string[]> {
  // the person is asked for first: the table of credentials need not be there where there is no account
  const [person] = (await pool.query<{ id: string }>('SELECT id FROM users WHERE break_glass')).rows;
  if (person === undefined) return [];
  if (totpKey === undefined) return ['auth.totp_key_env is required where the break-glass account exists'];
  const [held] = (await pool.query<{ totp_secret: Buffer }>('SELECT totp_secret FROM local_credentials WHERE user_id = $1', [person.id])).rows;
  if (held === undefined) return ['the break-glass account has no password and authenticator: run neburyx admin break-glass create --replace'];
  return openSecret(totpKey, held.totp_secret, { use: 'credential', bound: [person.id] }) !== undefined ? [] : ['the key in the variable auth.totp_key_env names does not open the authenticator of the break-glass account'];
}
