import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const NAMES_OF_THE_FIXTURE = ['Kelvarin Doswick', 'Orlune Padreth', 'Brisa Tolkenwe', 'Mavro Ennishal'];
export const IDENTIFIERS_OF_THE_FIXTURE = ['QX-48151623', 'ZV-90210777'];

export interface FixtureList {
  readonly listId: string;
  readonly version: string;
  readonly provenance: { readonly source: string; readonly publishedAt?: string };
  readonly entries: readonly unknown[];
}

/** A small list of invented names and identifiers. */
export function fixtureList(listId = 'invented-list', version = 'v1', overrides: Partial<FixtureList> = {}): FixtureList {
  return {
    listId,
    version,
    provenance: { source: 'An invented list for tests', publishedAt: '2026-01-15' },
    entries: [
      { entryId: 'e1', names: [NAMES_OF_THE_FIXTURE[0], NAMES_OF_THE_FIXTURE[1]], identifiers: [{ kind: 'serial', value: IDENTIFIERS_OF_THE_FIXTURE[0] }] },
      { entryId: 'e2', names: [NAMES_OF_THE_FIXTURE[2], NAMES_OF_THE_FIXTURE[3]], identifiers: [{ kind: 'serial', value: IDENTIFIERS_OF_THE_FIXTURE[1] }], category: 'invented' },
    ],
    ...overrides,
  };
}

export const sha256Of = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');

export function approvalText(entries: readonly { readonly file: string; readonly sha256: string }[]): string {
  return `lists:\n${entries.map((entry) => `  - file: ${entry.file}\n    sha256: ${entry.sha256}\n`).join('')}`;
}

const folders: string[] = [];

/** A folder of its own with the given files; `approved` names the lists the approval file lists, each with the checksum of its text unless one is given. */
export function makeWatchlistsFolder(files: Readonly<Record<string, string>>, approved: readonly (string | { readonly file: string; readonly sha256: string })[] = []): string {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-watchlists-'));
  folders.push(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const entries = approved.map((entry) => (typeof entry === 'string' ? { file: entry, sha256: sha256Of(files[entry] ?? '') } : entry));
  if (approved.length > 0) writeFileSync(join(folder, 'approved-lists.yaml'), approvalText(entries));
  return folder;
}

export function removeWatchlistsFolders(): void {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}
