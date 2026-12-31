import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHECKED_ACTIONS, INVESTIGATION_IDS, RESOURCE_TYPES, resourceShown, SOURCELESS_ACTIONS } from './view-rules.js';

const inventory = readFileSync(fileURLToPath(new URL('../../../../docs/audit-events.md', import.meta.url)), 'utf8');
const documented = [...new Set([...inventory.matchAll(/^\| `([a-z_.-]*[a-z_])` \|/gm)].map((match) => match[1] ?? ''))].sort();

const repository = fileURLToPath(new URL('../../../../', import.meta.url));

/** Every source file of the server and of the extensions, tests and their helpers aside. */
const sources: ReadonlyMap<string, string> = new Map(
  ['services/api/src', ...readdirSync(`${repository}ee`, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(`${repository}ee/${entry.name}/src`)).map((entry) => `ee/${entry.name}/src`)]
    .flatMap((folder) => readdirSync(`${repository}${folder}`, { recursive: true, encoding: 'utf8' }).map((file) => `${folder}/${file}`))
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.includes('/testing/'))
    .map((file) => [file, readFileSync(`${repository}${file}`, 'utf8')]),
);

/** The files that write an event naming an investigation as its resource, with the actions whose successful events they write. */
const INVESTIGATION_WRITERS: Readonly<Record<string, readonly (keyof typeof INVESTIGATION_IDS)[]>> = {
  'ee/evidence/src/capture-route.ts': ['evidence.pack.create'],
  'ee/evidence/src/pack-routes.ts': ['evidence.pack.read', 'evidence.pack.download'],
};

describe('the audit view rules', () => {
  it('declare the ids of every action whose writer names an investigation as the resource as checked', () => {
    const writers = [...sources].filter(([, text]) => text.includes("resourceType: 'investigation'")).map(([file]) => file);
    expect(writers.sort()).toEqual(Object.keys(INVESTIGATION_WRITERS).sort());
    for (const action of Object.values(INVESTIGATION_WRITERS).flat()) expect(INVESTIGATION_IDS[action], action).toBe('checked');
  });

  it('classify every resource type a writer names', () => {
    const constants = new Map([...sources.values()].flatMap((text) => [...text.matchAll(/const ([A-Z_]+) = '([^']*)'/g)].map((match) => [match[1], match[2]] as const)));
    const written = [...sources.values()].flatMap((text) => [...text.matchAll(/resourceType: (?:'([^']*)'|([A-Z_]+)\b)/g)].map((match) => match[1] ?? constants.get(match[2]) ?? match[2] ?? ''));
    expect(written.length).toBeGreaterThan(20);
    expect([...new Set(written)].filter((type) => !Object.hasOwn(RESOURCE_TYPES, type))).toEqual([]);
  });

  it('say for every documented action how it stands with investigation ids', () => {
    expect(documented.length).toBeGreaterThan(100);
    expect(Object.keys(INVESTIGATION_IDS).sort()).toEqual(documented);
  });

  it('trust only actions that are documented, and list only documented actions without a source', () => {
    for (const action of [...CHECKED_ACTIONS, ...SOURCELESS_ACTIONS]) expect(documented).toContain(action);
  });

  it('release the reference of an investigation only while it is live, and of a mapping name only where nothing is hidden', () => {
    const of = (type: string, live: boolean, restricted: boolean) => resourceShown({ type, ref: 'reference', live, restricted })?.ref ?? null;
    expect([of('investigation', true, false), of('investigation', false, false)]).toEqual(['reference', null]);
    expect([of('ask-intent', false, false), of('ask-intent', false, true)]).toEqual(['reference', null]);
    expect(of('entity', true, false)).toBeNull();
    expect(resourceShown({ type: 'constructor', ref: 'reference', live: false, restricted: false })).toBeNull();
  });
});
