import { writeFileSync } from 'node:fs';

/** Writes what a live test found to the file the release check names; without one, nothing is written. */
export function recordLive(found: object): void {
  const file = process.env['NBX_EE_LIVE_RECORD'];
  if (file !== undefined) writeFileSync(file, `${JSON.stringify(found)}\n`);
}
