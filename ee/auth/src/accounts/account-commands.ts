import { parseArgs } from 'node:util';
import type { ExtensionCommandDeployment } from '@neburyx/contracts';
import { z } from 'zod';
import type { AdminSubcommand } from '../admin/command.js';
import { openPool } from '../database.js';
import { createAccountService, type AccountCandidate, type AccountOutcome, type AccountSelector, type AccountService } from './account-service.js';
import { signInNameOf } from './sign-in-name.js';

export type OpenAccountService = (deployment: ExtensionCommandDeployment) => { readonly service: AccountService; readonly close: () => Promise<void> };

const openAccountService: OpenAccountService = (deployment) => {
  const pool = openPool(deployment.database);
  // the commands refuse a deployment without sign-in before this is opened
  const mode = deployment.identityMode === 'sso' ? 'sso' : 'user_based';
  return { service: createAccountService({ pool, writer: deployment.audit, newId: deployment.database.newId, mode }), close: () => pool.end() };
};

const SELECTORS = '<sign-in name> | --id <account id> | --email <address>';

const selectorSchema = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('name'), value: z.string().refine((name) => signInNameOf(name) !== undefined) }),
  z.strictObject({ by: z.literal('id'), value: z.guid() }),
  z.strictObject({ by: z.literal('email'), value: z.string().max(320).regex(/^[^\s@]+@[^\s@]+$/) }),
]);

function selectorOf(args: readonly string[]): AccountSelector | undefined {
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], options: { id: { type: 'string', multiple: true }, email: { type: 'string', multiple: true } }, allowPositionals: true, strict: true });
  } catch {
    return undefined;
  }
  const selectors: AccountSelector[] = [
    ...parsed.positionals.map((value) => ({ by: 'name' as const, value })),
    ...(parsed.values.id ?? []).map((value) => ({ by: 'id' as const, value })),
    ...(parsed.values.email ?? []).map((value) => ({ by: 'email' as const, value })),
  ];
  return selectors.length === 1 ? selectorSchema.safeParse(selectors[0]).data : undefined;
}

// a display name comes from an identity provider, so it must not move the cursor or recolour the operator's terminal
const printable = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');

function listed(candidates: readonly AccountCandidate[], lastChanged: boolean): string {
  return candidates.map((candidate) => `  ${candidate.id}  ${printable(candidate.displayName)}${lastChanged && candidate.status === 'disabled' ? `  (Last changed ${candidate.lastChanged.toISOString()})` : ''}\n`).join('');
}

function refusalOf(outcome: Exclude<AccountOutcome, { kind: 'done' | 'invite-revoked' }>, verb: 'disable' | 'enable', selector: AccountSelector): string {
  switch (outcome.kind) {
    case 'not-found':
      return 'no account matches\n';
    case 'unchanged':
      return verb === 'disable' ? 'the account is already disabled\n' : 'the account is already active\n';
    case 'break-glass':
      return `the break-glass account cannot be ${verb}d here\n`;
    case 'seeded':
      return `the built-in local user cannot be ${verb}d\n`;
    case 'unconfirmed':
      return 'the database did not confirm the change, so it may or may not have been made; run the command again to find out\n';
    case 'last-administrator':
      return 'this is the last active Administrator, so the account stays active\n';
    case 'name-taken':
      return 'another active account has this sign-in name, so the account stays disabled\n';
    case 'name-invited':
      return 'an open invite holds this sign-in name, so the account stays disabled\n';
    case 'ambiguous':
      return `several accounts match; name one with --id\n${listed(outcome.candidates, selector.by === 'name')}`;
  }
}

function accountSubcommand(verb: 'disable' | 'enable', open: OpenAccountService): AdminSubcommand {
  const usage = `${verb} ${SELECTORS}`;
  return {
    name: verb,
    usage,
    run: async (args, { io, deployment }) => {
      const selector = selectorOf(args);
      if (selector === undefined) {
        io.stderr.write(`usage: neburyx admin ${usage}\n`);
        return 2;
      }
      if (deployment.identityMode === 'none') {
        io.stderr.write('accounts need auth.mode to be set in the mapping file\n');
        return 1;
      }
      const { service, close } = open(deployment);
      try {
        const outcome = await service[verb](selector);
        if (outcome.kind !== 'done' && outcome.kind !== 'invite-revoked') {
          io.stderr.write(refusalOf(outcome, verb, selector));
          return 1;
        }
        if (outcome.kind === 'invite-revoked') io.stdout.write(`invite ${outcome.inviteId} is revoked\n`);
        else io.stdout.write(`account ${outcome.id} is ${verb}d${outcome.inviteId === undefined ? '' : ` and invite ${outcome.inviteId} is revoked`}\n`);
        return 0;
      } finally {
        await close();
      }
    },
  };
}

export function accountSubcommands(open: OpenAccountService = openAccountService): readonly AdminSubcommand[] {
  return [accountSubcommand('disable', open), accountSubcommand('enable', open)];
}
