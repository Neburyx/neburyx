import { parseArgs } from 'node:util';
import { canCarryInPath, linkPathOf, MAX_LINK_ADDRESS_LENGTH, signedLinkSchema, type ExtensionCommand, type ExtensionCommandDeployment } from '@neburyx/contracts';
import { isSignable, readLinkSecret, signatureOf } from './signed-link.js';

const DEFAULT_HOURS = 24;
const LONGEST_HOURS = 8760;
const HOURS = /^[1-9]\d{0,3}$/;
const USAGE = 'link <source> <entity-type> <stable-id> [--case-ref <reference>] [--expires-in <hours>]';
const WRONG_ARGUMENTS = 2;
const REFUSED = 1;

interface Wanted {
  readonly sourceId: string;
  readonly entityType: string;
  readonly stableId: string;
  readonly caseRef?: string;
  readonly hours: string | undefined;
}

function wantedOf(args: readonly string[]): Wanted | undefined {
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], allowPositionals: true, options: { 'case-ref': { type: 'string' }, 'expires-in': { type: 'string' } } });
  } catch {
    return undefined;
  }
  const [sourceId, entityType, stableId, ...rest] = parsed.positionals;
  if (sourceId === undefined || entityType === undefined || stableId === undefined || rest.length > 0) return undefined;
  const caseRef = parsed.values['case-ref'];
  return { sourceId, entityType, stableId, ...(caseRef === undefined ? {} : { caseRef }), hours: parsed.values['expires-in'] };
}

/** The signed address of what is wanted, or the sentence that says why there is none. No sentence holds a secret or a signature. */
function addressOf(wanted: Wanted, deployment: ExtensionCommandDeployment, env: Readonly<Record<string, string | undefined>>, at: Date): { readonly address: string } | { readonly refusal: string } {
  const { identityMode, signIn, sources } = deployment;
  if (identityMode === 'none') return { refusal: 'signed links need a sign-in mode: auth.mode is not set' };
  if (signIn?.links === undefined) return { refusal: 'signed links are not set up: the mapping file has no links block' };
  const secret = readLinkSecret(signIn.links.secretEnv, env);
  if (secret === undefined) return { refusal: 'the variable links.secret_env names must hold at least 32 bytes in base64' };
  const origin = signIn.publicOrigin;
  if (origin === undefined) return { refusal: 'server.public_url is not set or is not an address the application accepts' };

  const { sourceId, entityType, stableId, caseRef, hours = String(DEFAULT_HOURS) } = wanted;
  const source = sources.find((candidate) => candidate.id === sourceId);
  if (source === undefined) return { refusal: 'the mapping file names no source of that ID' };
  if (!source.entityTypes.includes(entityType)) return { refusal: 'the source has no entity type of that name' };
  if (!HOURS.test(hours) || Number(hours) > LONGEST_HOURS) return { refusal: `--expires-in is a whole number of hours from 1 to ${String(LONGEST_HOURS)}` };

  const expires = String(Math.floor(at.getTime() / 1000) + Number(hours) * 3600);
  const parts = { sourceId, entityType, stableId, ...(caseRef === undefined ? {} : { caseRef }), expires };
  const unfit = { refusal: 'a link cannot carry this stable ID or case reference: a stable ID has no control character and fits in a path, and a case reference has 1 to 100 characters' };
  // nothing is signed before the check of a link and the reader of an address would take every part of it
  if (!signedLinkSchema.safeParse(parts).success || !isSignable(parts) || !canCarryInPath(stableId)) return unfit;
  const address = `${origin}${linkPathOf({ ...parts, signature: signatureOf(parts, secret) })}`;
  // the reader bounds the whole address it is given, not the path alone
  return address.length > MAX_LINK_ADDRESS_LENGTH ? { refusal: `the link would be longer than ${String(MAX_LINK_ADDRESS_LENGTH)} characters` } : { address };
}

/** `neburyx link`: prints one signed deep link. It reads no source and gives no access, so it records no event. */
export function createLinkCommand(now: () => Date = () => new Date()): ExtensionCommand {
  return {
    name: 'link',
    needsDeployment: true,
    usage: USAGE,
    run: (args, env, io, deployment) => {
      const wanted = wantedOf(args);
      if (wanted === undefined) {
        io.stderr.write(`usage: neburyx ${USAGE}\n`);
        return Promise.resolve(WRONG_ARGUMENTS);
      }
      const answer = deployment === undefined ? { refusal: 'this command works on an installation and none was opened' } : addressOf(wanted, deployment, env, now());
      if ('refusal' in answer) {
        io.stderr.write(`${answer.refusal}\n`);
        return Promise.resolve(REFUSED);
      }
      io.stdout.write(`${answer.address}\n`);
      return Promise.resolve(0);
    },
  };
}
