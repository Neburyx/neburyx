// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTION_NAMES, actionChoiceName } from './audit-labels.js';

const guide = readFileSync(resolve(import.meta.dirname, '../../../../docs/audit-events.md'), 'utf8');
const documented = [...new Set([...guide.matchAll(/^\| `([a-z_.-]*[a-z_])` \|/gm)].map((match) => match[1] ?? ''))].sort();

describe('the names of the audit actions', () => {
  it('has one for every action of the guide, and no other', () => {
    expect(Object.keys(ACTION_NAMES).sort()).toEqual(documented);
  });

  it('tells every action from the others where one is chosen', () => {
    const choices = documented.map(actionChoiceName);
    expect(choices.filter((choice, index) => choices.indexOf(choice) !== index)).toEqual([]);
    expect(actionChoiceName('entity.search_facets')).toBe('Loaded search facets');
    expect(actionChoiceName('export.create')).toBe('Exported evidence · export.create');
  });
});
