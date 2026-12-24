import type { Mutant } from './types.ts';

export const mutants: readonly Mutant[] = [
  {
    // every read takes what is hidden from here, the gate included, so that nothing is left to notice the difference
    id: 'hidden-types-are-not-narrowed',
    edits: [{
      file: 'services/api/src/mapping/narrow.ts',
      find: 'return entityTypes.length === 0 && relationshipTypes.length === 0 ? undefined : { entityTypes, relationshipTypes };',
      replace: 'return undefined;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search by a person a type is hidden from',
      title: 'names no hidden type in its notes of what could not be searched',
      failure: 'not to match /vault|Vault|STORED_IN/',
    }],
  },
  {
    id: 'role-policy-ignores-a-missing-grant',
    edits: [{
      file: 'ee/policy/src/role-policy.ts',
      find: 'principal.grants?.find((each) => each.sourceId === sourceId);',
      replace: 'principal.grants?.find((each) => each.sourceId === sourceId) ?? { sourceId, viewSensitive: false };',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/identity/grant-parity.integration.test.ts',
      suite: 'a source with no grant',
      title: 'answers POST /v1/search/entities as a source that is not configured, and reads nothing',
      declared: 'answers $label as a source that is not configured, and reads nothing',
      row: "label: 'POST /v1/search/entities'",
      failure: 'expected { status: 200, body:',
    }],
  },
];
