import type { ExportStore } from '../db/exports-repository.js';
import type { ExportFileStore } from './store.js';

/** Removes a file that no row will name again, and only then its cleanup record, so a removal that fails leaves any record for the cleanup task. */
export async function removeReleasedFile(files: ExportFileStore, exports: Pick<ExportStore, 'forgetFileCleanup' | 'queueFileCleanup'>, storageKey: string): Promise<void> {
  await files.remove(storageKey);
  await exports.forgetFileCleanup(storageKey);
  // a writer can publish the file after the removal found none, and its own queueing is lost with the record just forgotten
  if ((await files.read(storageKey)) !== undefined) await exports.queueFileCleanup(storageKey);
}
