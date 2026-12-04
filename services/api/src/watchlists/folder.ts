import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

/** What is wrong with the watchlists folder setting, or `undefined` when it is fit to be read. Nothing is created. */
export function watchlistsFolderProblem(folder: string): string | undefined {
  if (!isAbsolute(folder)) return 'must be an absolute path';
  try {
    if (!statSync(folder).isDirectory()) return 'is not a folder';
    accessSync(folder, constants.R_OK | constants.X_OK);
    return undefined;
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT' ? 'does not exist' : 'cannot be read by this process';
  }
}
