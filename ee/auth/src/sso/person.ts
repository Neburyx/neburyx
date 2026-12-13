import type pg from 'pg';
import type { IdTokenClaims } from './provider.js';

const MAX_SUBJECT = 255;
const MAX_NAME = 255;
const MAX_EMAIL = 320;
const EMAIL = /^[^\s@]+@[^\s@]+$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** Half of a character, which is stored as another one. */
const LONE_SURROGATE = /\p{Surrogate}/u;

export interface SignedInPerson {
  readonly issuer: string;
  readonly subject: string;
  readonly displayName: string;
  readonly email: string | null;
}

export interface WrittenPerson {
  readonly id: string;
  readonly role: 'administrator' | 'investigator' | 'viewer' | null;
}

const usableName = (value: unknown): value is string => typeof value === 'string' && !LONE_SURROGATE.test(value) && value.trim() !== '' && [...value].length <= MAX_NAME && !CONTROL.test(value);

/** Undefined when the token names no subject that can be kept. */
export function personOf(claims: IdTokenClaims): SignedInPerson | undefined {
  const { iss, sub, name, preferred_username: preferred, email } = claims;
  // two subjects that differ only in such a half would be one account
  if (sub === '' || LONE_SURROGATE.test(sub) || [...sub].length > MAX_SUBJECT || sub.includes('\u0000')) return undefined;
  const displayName = [name, preferred].find(usableName) ?? sub;
  const usable = typeof email === 'string' && !LONE_SURROGATE.test(email) && email.length <= MAX_EMAIL && EMAIL.test(email) && !CONTROL.test(email);
  return { issuer: iss, subject: sub, displayName, email: usable ? email : null };
}

/**
 * The row of this issuer and subject, made with no role when there is none, with its name and email as the provider now gives them.
 * A person who is not active is not refreshed, and nothing is given.
 * The role given is the one stored before this sign-in, and the row stays locked until the transaction ends.
 */
export async function writePerson(client: Pick<pg.ClientBase, 'query'>, id: string, person: SignedInPerson): Promise<WrittenPerson | undefined> {
  const written = await client.query<WrittenPerson>(
    `INSERT INTO users (id, issuer, subject, display_name, email) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (issuer, subject) DO UPDATE SET display_name = EXCLUDED.display_name, email = EXCLUDED.email, updated_at = now() WHERE users.status = 'active'
     RETURNING id, role`,
    [id, person.issuer, person.subject, person.displayName, person.email],
  );
  return written.rows[0];
}

export async function writeRole(client: Pick<pg.ClientBase, 'query'>, id: string, role: WrittenPerson['role']): Promise<void> {
  await client.query('UPDATE users SET role = $2, updated_at = now() WHERE id = $1', [id, role]);
}
