import type { ExtensionCommandTerminal } from '@neburyx/contracts';
import { signInNameOf } from '../accounts/sign-in-name.js';
import type { AdminContext, AdminSubcommand } from '../admin/command.js';
import { base32, keyUri } from '../authenticator/key-uri.js';
import { matchTotpStep, newTotpSecret } from '../authenticator/totp.js';
import { readTotpKey } from '../authenticator/totp-key.js';
import { openPool } from '../database.js';
import { loadCommonPasswords } from '../password/common-passwords.js';
import { hashPassword } from '../password/password-hash.js';
import { passwordProblem, type PasswordProblem } from '../password/password-rule.js';
import { breakGlassName, createBreakGlass, replaceBreakGlass, takenBy, unlockBreakGlass, type Taken } from './account.js';

const USAGE = 'break-glass <create [--replace] | unlock>';
const NO_ACCOUNT = 'there is no break-glass account\n';
const WRONG_MODE = 'the break-glass account is for single sign-on: set auth.mode to sso\n';
const TRIES = 3;

const TAKEN: Record<Taken, string> = {
  'account-exists': 'the break-glass account already exists\n',
  'name-in-use': 'an account already has this sign-in name\n',
};

const PASSWORD_PROBLEMS: Record<PasswordProblem, string> = {
  'password-too-short': 'the password needs at least 12 characters\n',
  'password-too-long': 'the password may have at most 128 characters\n',
  'password-too-common': 'this password is too common\n',
};

async function askPassword(terminal: ExtensionCommandTerminal, say: (text: string) => void): Promise<string | undefined> {
  const common = loadCommonPasswords();
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const password = await terminal.askSecret('Password: ');
    const problem = passwordProblem(password, common);
    if (problem !== undefined) say(PASSWORD_PROBLEMS[problem]);
    else if ((await terminal.askSecret('Password again: ')) !== password) say('the two passwords differ\n');
    else return password;
  }
  return undefined;
}

/** Shows a new authenticator key and gives it, with the step of the code that proved it, once a current code of it is typed. */
async function enrol(terminal: ExtensionCommandTerminal, say: (text: string) => void, account: string, organization: string | undefined): Promise<{ readonly secret: Buffer; readonly step: number } | undefined> {
  const secret = newTotpSecret();
  const key = base32(secret);
  say(`Add this key to an authenticator app:\n  ${key.match(/.{1,4}/g)?.join(' ') ?? key}\n  ${keyUri(key, account, organization)}\n`);
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const step = matchTotpStep(secret, (await terminal.ask('Code from the app: ')).replaceAll(' ', ''), new Date());
    if (step !== undefined) return { secret, step };
    say('that code is not the current one\n');
  }
  return undefined;
}

/** What a command says when it refuses; it exits 1. */
const refusing = (io: AdminContext['io']) => (text: string): number => {
  io.stderr.write(text);
  return 1;
};

async function create({ env, io, deployment }: AdminContext, replace: boolean): Promise<number> {
  const refuse = refusing(io);
  if (deployment.identityMode !== 'sso') return refuse(WRONG_MODE);
  const variable = deployment.signIn?.totpKeyEnv;
  const totpKey = variable === undefined ? undefined : readTotpKey(variable, env);
  if (totpKey === undefined) return refuse('auth.totp_key_env must name a variable that holds 32 bytes in base64\n');
  const { terminal } = deployment;
  if (terminal === undefined) return refuse('this command asks for a password: run it in an interactive terminal\n');
  const say = (text: string): void => void io.stdout.write(text);

  const pool = openPool(deployment.database);
  try {
    const store = { pool, writer: deployment.audit, newId: deployment.database.newId, totpKey };
    let signInName: string | undefined;
    if (replace) {
      signInName = await breakGlassName(pool);
      if (signInName === undefined) return refuse(NO_ACCOUNT);
    } else {
      const already = await takenBy(pool, undefined);
      if (already !== undefined) return refuse(TAKEN[already]);
      signInName = signInNameOf(await terminal.ask('Sign-in name: '));
      if (signInName === undefined) return refuse('a sign-in name is 3 to 64 of the letters a to z, digits and . _ @ -\n');
      const taken = await takenBy(pool, signInName);
      if (taken !== undefined) return refuse(TAKEN[taken]);
    }
    const password = await askPassword(terminal, say);
    if (password === undefined) return refuse('no password was set, so nothing was saved\n');
    const authenticator = await enrol(terminal, say, signInName, deployment.organization ?? undefined);
    if (authenticator === undefined) return refuse('the authenticator was not confirmed, so nothing was saved\n');
    const factors = { passwordHash: await hashPassword(password), ...authenticator };
    if (replace) {
      if (!(await replaceBreakGlass(store, factors))) return refuse(NO_ACCOUNT);
      say(`The break-glass account ${signInName} has a new password and authenticator. Its sessions are ended.\n`);
      return 0;
    }
    const beaten = await createBreakGlass(store, { signInName, ...factors });
    if (beaten !== undefined) return refuse(TAKEN[beaten]);
    say(`The break-glass account ${signInName} is created.\n`);
    return 0;
  } finally {
    await pool.end();
  }
}

async function unlock({ io, deployment }: AdminContext): Promise<number> {
  const refuse = refusing(io);
  if (deployment.identityMode !== 'sso') return refuse(WRONG_MODE);
  const pool = openPool(deployment.database);
  try {
    const unlocked = await unlockBreakGlass({ pool, writer: deployment.audit, newId: deployment.database.newId });
    if (unlocked !== 'unlocked') return refuse(unlocked === 'no-account' ? NO_ACCOUNT : 'the break-glass account has no password and authenticator: run neburyx admin break-glass create --replace\n');
    io.stdout.write('The sign-in limits of the break-glass account are cleared.\n');
    return 0;
  } finally {
    await pool.end();
  }
}

export const breakGlassSubcommand: AdminSubcommand = {
  name: 'break-glass',
  usage: USAGE,
  run: async (args, context) => {
    const [verb, flag] = args;
    if (verb === 'create' && args.length === 1) return create(context, false);
    if (verb === 'create' && args.length === 2 && flag === '--replace') return create(context, true);
    if (verb === 'unlock' && args.length === 1) return unlock(context);
    context.io.stderr.write(`usage: neburyx admin ${USAGE}\n`);
    return 2;
  },
};
