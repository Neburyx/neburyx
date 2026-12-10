import { access, constants, stat } from 'node:fs/promises';
import { EVIDENCE_SETTING_NAMES, type EvidenceUnavailableReason } from '@neburyx/contracts';
import type { PackSigner } from './signer.js';
import { loadSigningKey } from './signing-key.js';

export type EvidenceSettings =
  | { readonly state: 'unconfigured'; readonly reason: Exclude<EvidenceUnavailableReason, 'not-in-this-edition'> }
  | { readonly state: 'ready'; readonly signer: PackSigner; readonly directory: string }
  | { readonly state: 'refused'; readonly problems: readonly string[] };

type Directory = { readonly state: 'unset' } | { readonly state: 'ok'; readonly path: string } | { readonly state: 'refused'; readonly problem: string };

const refusedDirectory = (reason: string): Directory => ({ state: 'refused', problem: `${EVIDENCE_SETTING_NAMES.storeDirectory}: ${reason}` });

/** Looks at the store folder without creating, changing or writing anything in it; no sentence holds the path. */
async function checkDirectory(env: Readonly<Record<string, string | undefined>>): Promise<Directory> {
  const path = env[EVIDENCE_SETTING_NAMES.storeDirectory];
  if (path === undefined || path === '') return { state: 'unset' };
  if (!path.startsWith('/')) return refusedDirectory('the path must be absolute');
  let found;
  try {
    found = await stat(path);
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    return refusedDirectory(code === 'ENOENT' ? 'the folder does not exist' : 'the folder cannot be inspected');
  }
  if (!found.isDirectory()) return refusedDirectory('the path is not a folder');
  try {
    await access(path, constants.W_OK | constants.X_OK);
  } catch {
    return refusedDirectory('the folder cannot be written by this process');
  }
  return { state: 'ok', path };
}

/** Reads the two settings that turn evidence packs on: the signing key file and the store folder. A key or a folder that is set and refused stops the start whatever the other says. */
export async function loadEvidenceSettings(env: Readonly<Record<string, string | undefined>>): Promise<EvidenceSettings> {
  const key = await loadSigningKey(env);
  const directory = await checkDirectory(env);
  const problems = [...(key.state === 'refused' ? key.problems : []), ...(directory.state === 'refused' ? [directory.problem] : [])];
  if (problems.length > 0) return { state: 'refused', problems };
  if (key.state === 'ready' && directory.state === 'ok') return { state: 'ready', signer: key.signer, directory: directory.path };
  if (key.state === 'ready') return { state: 'unconfigured', reason: 'store-not-configured' };
  if (directory.state === 'ok') return { state: 'unconfigured', reason: 'key-not-configured' };
  return { state: 'unconfigured', reason: 'not-configured' };
}
