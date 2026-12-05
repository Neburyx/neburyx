import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel } from '../mapping/model.js';
import { baseSource, fileOf } from './mapping.js';

/** The reserved name of the test destination: nothing resolves it, nothing is ever sent to it. */
export const LOOKUP_HOST = 'lookup.example.test';
const folders: string[] = [];

/** The text of the mapping file the tests start the API with. */
export const LOOKUP_MAPPING_TEXT = fileOf(
  baseSource({
    entities: [
      { type: 'node_a', label: 'NodeA', stable_id: 'id', search: ['name', 'code'], filterable: ['status'] },
      { type: 'node_b', label: 'NodeB', stable_id: 'key' },
    ],
  }),
);

/** A mapping of two invented entity types: `node_a` (properties `id`, `name`, `code`, `status`) and `node_b` (`key`). */
export function lookupMapping(): MappingModel {
  return parseMapping(LOOKUP_MAPPING_TEXT, 'mapping.yaml');
}

export type Plain = Record<string, unknown>;

/** One valid destination of the invented mapping; any key replaced by `over`. */
export function destinationOf(over: Plain = {}): Plain {
  return {
    id: 'outside-one',
    label: 'Outside one',
    url: `https://${LOOKUP_HOST}/v1/check`,
    kind: 'check',
    fields: [
      { entityType: 'node_a', property: 'name', parameter: 'subject_name' },
      { entityType: 'node_a', property: 'code', parameter: 'subject_code' },
    ],
    ...over,
  };
}

export function lookupFileText(...destinations: Plain[]): string {
  return stringify({ destinations });
}

/** Writes a lookup file in a folder of its own and returns its absolute path. */
export function makeLookupFile(text: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-lookup-'));
  folders.push(folder);
  const path = join(folder, 'lookup.yaml');
  writeFileSync(path, text);
  return path;
}

export function removeLookupFolders(): void {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}
