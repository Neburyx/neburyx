import { parseArgs } from 'node:util';
import { z } from 'zod';
import { signInNameOf } from '../accounts/sign-in-name.js';
import type { AdminSubcommand } from '../admin/command.js';
import { readTotpKey } from '../authenticator/totp-key.js';
import { openPool } from '../database.js';
import { issueInvite, type NewInvite } from './issue.js';

const USAGE = 'invite --role <administrator|investigator|viewer> [--name <name>] [--email <address>] <sign-in name>';

const roleSchema = z.enum(['administrator', 'investigator', 'viewer']);
const displayNameSchema = z.string().refine((name) => [...name].length >= 1 && [...name].length <= 200 && !/\p{Cc}/u.test(name));
const emailSchema = z.email().max(254);

type Arguments = { readonly ok: true; readonly invite: NewInvite } | { readonly ok: false; readonly problem: string };

function readArguments(args: readonly string[]): Arguments {
  const problem = (text: string): Arguments => ({ ok: false, problem: text });
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], allowPositionals: true, options: { role: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' } } });
  } catch {
    return problem('an option is unknown or has no value');
  }
  const { values, positionals } = parsed;
  const [given, ...more] = positionals;
  if (given === undefined || more.length > 0) return problem('give one sign-in name');
  const signInName = signInNameOf(given);
  if (signInName === undefined) return problem('a sign-in name is 3 to 64 of the letters a to z, digits and . _ @ -');
  const role = roleSchema.safeParse(values.role);
  if (!role.success) return problem('--role must be administrator, investigator or viewer');
  const displayName = displayNameSchema.safeParse(values.name ?? signInName);
  if (!displayName.success) return problem('--name is 1 to 200 characters with no control characters');
  const email = emailSchema.optional().safeParse(values.email);
  if (!email.success) return problem('--email is not an e-mail address');
  return { ok: true, invite: { signInName, displayName: displayName.data, email: email.data, role: role.data } };
}

/** Why this installation can issue no invite that could be accepted, or what a link needs from it. */
function installationOf({ env, deployment }: Parameters<AdminSubcommand['run']>[1]): { readonly publicOrigin: string } | { readonly refusal: string } {
  if (deployment.identityMode !== 'user_based') return { refusal: 'invites are for user-based sign-in: set auth.mode to user_based' };
  const { publicOrigin, totpKeyEnv } = deployment.signIn ?? {};
  if (publicOrigin === undefined) return { refusal: 'server.public_url is not set or not allowed, so no link can be made' };
  if (totpKeyEnv === undefined || readTotpKey(totpKeyEnv, env) === undefined) return { refusal: 'the variable auth.totp_key_env names must hold 32 bytes in base64' };
  return { publicOrigin };
}

export const inviteSubcommand: AdminSubcommand = {
  name: 'invite',
  usage: USAGE,
  run: async (args, context) => {
    const { io, deployment } = context;
    const read = readArguments(args);
    if (!read.ok) {
      io.stderr.write(`${read.problem}\nusage: neburyx admin ${USAGE}\n`);
      return 2;
    }
    const installation = installationOf(context);
    if ('refusal' in installation) {
      io.stderr.write(`${installation.refusal}\n`);
      return 1;
    }
    const pool = openPool(deployment.database);
    try {
      const issued = await issueInvite(pool, read.invite, { writer: deployment.audit, newId: deployment.database.newId });
      if (!issued.ok) {
        io.stderr.write(issued.taken === 'name-in-use' ? 'an account already has this sign-in name\n' : 'an invite for this sign-in name is still open; it can be used or expires within 24 hours\n');
        return 1;
      }
      io.stdout.write(`Invite for ${read.invite.signInName} (${read.invite.role}). It works once, for 24 hours, for whoever holds it:\n${installation.publicOrigin}/invite#t=${issued.token}\n`);
      return 0;
    } finally {
      await pool.end();
    }
  },
};
