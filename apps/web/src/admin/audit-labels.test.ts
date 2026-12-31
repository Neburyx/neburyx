// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTION_NAMES } from '@neburyx/contracts';
import { actionChoiceName, detailName, detailValue } from './audit-labels.js';
import { resourceName } from './audit-event.js';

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

describe('a change of a console setting', () => {
  it('is told by the feature’s name and in words, never by its key', () => {
    expect(resourceName({ type: 'setting', ref: 'features.summary' })).toBe('AI case summary');
    expect(resourceName({ type: 'setting', ref: 'features.unknown' })).toBe('Console setting');
    expect([detailName({ field: 'settingBefore', value: 'on' }), detailValue({ field: 'settingBefore', value: 'on' })]).toEqual(['From', 'on']);
  });
});
