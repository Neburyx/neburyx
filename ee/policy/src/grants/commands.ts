import { parseArgs } from 'node:util';
import type { ExtensionCommand, ExtensionCommandDeployment, ExtensionCommandIo } from '@neburyx/contracts';
import { openPool } from '../database.js';
import { grantAccess, listGrants, revokeAccess, type Refusal } from './store.js';

const GRANT_USAGE = 'grant [--sensitive] <person> <source>';
const REVOKE_USAGE = 'revoke <person> <source>';
const GRANTS_USAGE = 'grants [<person>]';

const NO_MODE = 'grants are for an install with a sign-in mode: set auth.mode';

const REFUSALS: Readonly<Record<Refusal, string>> = {
  'unknown-person': 'no person has this sign-in name or id',
  'disabled-person': 'this person is disabled and cannot be given access; enable them first',
  'unknown-source': 'no source has this id; start the API once after naming it in the mapping file',
  'removed-source': 'this source is no longer in the mapping file',
};

type Arguments = { readonly ok: true; readonly person: string; readonly sourceId: string; readonly sensitive: boolean } | { readonly ok: false; readonly problem: string };

function readArguments(args: readonly string[], allowSensitive: boolean): Arguments {
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], allowPositionals: true, options: allowSensitive ? { sensitive: { type: 'boolean' } } : {} });
  } catch {
    return { ok: false, problem: 'an option is unknown' };
  }
  const [person, sourceId, ...more] = parsed.positionals;
  if (person === undefined || sourceId === undefined || more.length > 0) return { ok: false, problem: 'give one person and one source' };
  return { ok: true, person, sourceId, sensitive: allowSensitive && 'sensitive' in parsed.values && parsed.values['sensitive'] === true };
}

function wrongArguments(io: ExtensionCommandIo, problem: string, usage: string): number {
  io.stderr.write(`${problem}\nusage: neburyx ${usage}\n`);
  return 2;
}

function refuseWithoutMode(deployment: ExtensionCommandDeployment, io: ExtensionCommandIo): boolean {
  if (deployment.identityMode !== 'none') return false;
  io.stderr.write(`${NO_MODE}\n`);
  return true;
}

function grantCommand(): ExtensionCommand {
  return {
    name: 'grant',
    usage: GRANT_USAGE,
    needsDeployment: true,
    run: async (args, _env, io, deployment) => {
      const read = readArguments(args, true);
      if (!read.ok) return wrongArguments(io, read.problem, GRANT_USAGE);
      if (deployment === undefined || refuseWithoutMode(deployment, io)) return 1;
      const pool = openPool(deployment.database);
      try {
        const result = await grantAccess(pool, { person: read.person, sourceId: read.sourceId, viewSensitive: read.sensitive }, { writer: deployment.audit, newId: deployment.database.newId });
        if (result.outcome === 'refused') {
          io.stderr.write(`${REFUSALS[result.refusal]}\n`);
          return 1;
        }
        const words = { granted: 'Granted', changed: 'Changed the grant of', held: 'Already granted:' }[result.outcome];
        const flag = read.sensitive ? 'with the sensitive-properties grant' : 'without the sensitive-properties grant';
        io.stdout.write(`${words} ${read.person} on ${read.sourceId} ${flag}. It applies to their next request.\n`);
        return 0;
      } finally {
        await pool.end();
      }
    },
  };
}

function revokeCommand(): ExtensionCommand {
  return {
    name: 'revoke',
    usage: REVOKE_USAGE,
    needsDeployment: true,
    run: async (args, _env, io, deployment) => {
      const read = readArguments(args, false);
      if (!read.ok) return wrongArguments(io, read.problem, REVOKE_USAGE);
      if (deployment === undefined || refuseWithoutMode(deployment, io)) return 1;
      const pool = openPool(deployment.database);
      try {
        const result = await revokeAccess(pool, { person: read.person, sourceId: read.sourceId }, { writer: deployment.audit, newId: deployment.database.newId });
        if (result.outcome === 'refused') {
          io.stderr.write(`${REFUSALS[result.refusal]}\n`);
          return 1;
        }
        if (result.outcome === 'not-held') {
          io.stderr.write('this person holds no grant for this source\n');
          return 1;
        }
        io.stdout.write(`Revoked the grant of ${read.person} on ${read.sourceId}. It applies to their next request.\n`);
        return 0;
      } finally {
        await pool.end();
      }
    },
  };
}

function grantsCommand(): ExtensionCommand {
  return {
    name: 'grants',
    usage: GRANTS_USAGE,
    needsDeployment: true,
    run: async (args, _env, io, deployment) => {
      const [person, ...more] = args;
      if (more.length > 0 || person?.startsWith('-') === true) return wrongArguments(io, 'give at most one person', GRANTS_USAGE);
      if (deployment === undefined || refuseWithoutMode(deployment, io)) return 1;
      const pool = openPool(deployment.database);
      try {
        const people = await listGrants(pool, person);
        if (people === undefined) {
          io.stderr.write(`${REFUSALS['unknown-person']}\n`);
          return 1;
        }
        for (const entry of people) {
          io.stdout.write(`${entry.id}  ${entry.displayName}  ${entry.role ?? 'no role'}${entry.disabled ? '  disabled' : ''}\n`);
          if (entry.grants.length === 0) io.stdout.write('  no grants\n');
          for (const grant of entry.grants) io.stdout.write(`  ${grant.sourceId}${grant.viewSensitive ? '  sensitive-properties grant' : ''}\n`);
        }
        return 0;
      } finally {
        await pool.end();
      }
    },
  };
}

export function createGrantCommands(): readonly ExtensionCommand[] {
  return [grantCommand(), revokeCommand(), grantsCommand()];
}
