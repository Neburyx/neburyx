import { EVIDENCE_SETTING_NAMES } from '@neburyx/contracts';
import { access, constants, readFile, stat } from 'node:fs/promises';
import { createLocalSigner, PackKeyError, type PackSigner } from './signer.js';

export const SIGNING_KEY_FILE_VARIABLE = EVIDENCE_SETTING_NAMES.signingKeyFile;

export type SigningKey =
  | { readonly state: 'unconfigured' }
  | { readonly state: 'ready'; readonly signer: PackSigner }
  | { readonly state: 'refused'; readonly problems: readonly string[] };

const GROUP_AND_OTHER_BITS = 0o077;

const refused = (reason: string): SigningKey => ({ state: 'refused', problems: [`${SIGNING_KEY_FILE_VARIABLE}: ${reason}`] });

/** Reads the signing key from the file the environment names. A sentence never holds any of the file's text. */
export async function loadSigningKey(env: Readonly<Record<string, string | undefined>>): Promise<SigningKey> {
  const path = env[SIGNING_KEY_FILE_VARIABLE];
  if (path === undefined || path === '') return { state: 'unconfigured' };
  if (!path.startsWith('/')) return refused('the path must be absolute');
  let found;
  try {
    found = await stat(path);
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    return refused(code === 'ENOENT' ? 'the file does not exist' : 'the file cannot be inspected');
  }
  if (!found.isFile()) return refused('the path is not a regular file');
  if (found.size === 0) return refused('the file is empty');
  if ((found.mode & GROUP_AND_OTHER_BITS) !== 0) return refused('the file can be read by group or others; owner-only access is required (mode 0600)');
  try {
    await access(path, constants.R_OK);
  } catch {
    return refused('the file cannot be read by this process');
  }
  const text = await readFile(path, 'utf8').catch(() => undefined);
  if (text === undefined) return refused('the file cannot be read by this process');
  try {
    return { state: 'ready', signer: createLocalSigner(text) };
  } catch (error) {
    if (error instanceof PackKeyError) return refused(error.code === 'wrong-type' ? 'the file holds a key that is not an Ed25519 key' : 'the file does not hold a PEM private key');
    throw error;
  }
}
