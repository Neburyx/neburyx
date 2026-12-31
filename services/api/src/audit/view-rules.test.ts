import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHECKED_ACTIONS, INVESTIGATION_IDS, resourceShown, SOURCELESS_ACTIONS } from './view-rules.js';

const inventory = readFileSync(fileURLToPath(new URL('../../../../docs/audit-events.md', import.meta.url)), 'utf8');
const documented = [...new Set([...inventory.matchAll(/^\| `([a-z_.-]*[a-z_])` \|/gm)].map((match) => match[1] ?? ''))].sort();

describe('the audit view rules', () => {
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
