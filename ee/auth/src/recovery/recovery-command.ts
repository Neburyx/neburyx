import { parseArgs } from 'node:util';
import { signInNameOf } from '../accounts/sign-in-name.js';
import type { AdminSubcommand } from '../admin/command.js';
import { linkInstallationOf } from '../admin/link-installation.js';
import { openPool } from '../database.js';
import { issueRecoveryLink, type RecoveryPurpose } from './issue.js';

const USAGE = 'recovery-link --reset <password|authenticator> <sign-in name>';

const PURPOSES: ReadonlyMap<string, RecoveryPurpose> = new Map([
  ['password', 'password_reset'],
  ['authenticator', 'mfa_reset'],
]);

const REFUSALS = {
  'no-account': 'no active account has this sign-in name\n',
  'break-glass': 'the break-glass account is not recovered with a link\n',
  'key-mismatch': "the key in the variable auth.totp_key_env names does not open this account's authenticator, so a password link would not work; use --reset authenticator\n",
};

type Arguments = { readonly ok: true; readonly signInName: string; readonly reset: string; readonly purpose: RecoveryPurpose } | { readonly ok: false; readonly problem: string };

function readArguments(args: readonly string[]): Arguments {
  const problem = (text: string): Arguments => ({ ok: false, problem: text });
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], allowPositionals: true, options: { reset: { type: 'string' } } });
  } catch {
    return problem('an option is unknown or has no value');
  }
  const [given, ...more] = parsed.positionals;
  if (given === undefined || more.length > 0) return problem('give one sign-in name');
  const signInName = signInNameOf(given);
  if (signInName === undefined) return problem('a sign-in name is 3 to 64 of the letters a to z, digits and . _ @ -');
  const reset = parsed.values.reset;
  const purpose = reset === undefined ? undefined : PURPOSES.get(reset);
  if (reset === undefined || purpose === undefined) return problem('--reset must be password or authenticator');
  return { ok: true, signInName, reset, purpose };
}

export const recoveryLinkSubcommand: AdminSubcommand = {
  name: 'recovery-link',
  usage: USAGE,
  run: async (args, { env, io, deployment }) => {
    const read = readArguments(args);
    if (!read.ok) {
      io.stderr.write(`${read.problem}\nusage: neburyx admin ${USAGE}\n`);
      return 2;
    }
    const installation = linkInstallationOf(deployment, env, 'recovery links');
    if ('refusal' in installation) {
      io.stderr.write(`${installation.refusal}\n`);
      return 1;
    }
    const pool = openPool(deployment.database);
    try {
      const issued = await issueRecoveryLink(pool, read.signInName, read.purpose, { writer: deployment.audit, newId: deployment.database.newId, totpKey: installation.totpKey });
      if (!issued.ok) {
        io.stderr.write(REFUSALS[issued.refused]);
        return 1;
      }
      io.stdout.write(`Recovery link for ${read.signInName} (new ${read.reset}). It works once, for 72 hours, for whoever holds it:\n${installation.publicOrigin}/recover#t=${issued.token}\n`);
      return 0;
    } finally {
      await pool.end();
    }
  },
};
