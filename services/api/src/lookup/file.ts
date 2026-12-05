import { isAbsolute } from 'node:path';
import { readBounded } from '../watchlists/load.js';
import { LookupConfigError } from './error.js';
import { MAX_CONFIG_FILE_BYTES } from './limits.js';

/** The text of the operator's lookup file, or a refusal that names what is wrong with the setting or the file and never its content. */
export function readLookupFile(path: string): string {
  if (!isAbsolute(path)) throw new LookupConfigError('must be an absolute path');
  const outcome = readBounded(path, MAX_CONFIG_FILE_BYTES);
  if (outcome.status === 'read') return outcome.bytes.toString('utf8');
  if (outcome.status === 'absent' || outcome.status === 'not-a-file') throw new LookupConfigError('does not name a file');
  if (outcome.status === 'too-large') throw new LookupConfigError(`names a file larger than ${MAX_CONFIG_FILE_BYTES} bytes`);
  throw new LookupConfigError('names a file this process cannot read');
}
