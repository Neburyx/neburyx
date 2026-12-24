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
    }, {
      path: 'search',
      file: 'services/api/src/identity/grant-parity.integration.test.ts',
      suite: 'a source with no grant',
      title: 'answers POST /v1/search/entities/more as a source that is not configured, and reads nothing',
      declared: 'answers $label as a source that is not configured, and reads nothing',
      row: "label: 'POST /v1/search/entities/more'",
      failure: 'expected { status: 409, body:',
    }],
  },
  {
    id: 'hidden-relationship-types-are-not-narrowed',
    edits: [{
      file: 'services/api/src/mapping/narrow.ts',
      find: 'const hiddenRelationshipTypes = new Set(restriction.relationshipTypes);',
      replace: 'const hiddenRelationshipTypes = new Set<string>();',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search by a person a type is hidden from',
      title: 'leaves a restricted relationship type out of the evidence search, its pages, the counts and the context',
      failure: "to deeply equal { sourceId: 'demo'",
    }],
  },
  {
    id: 'search-reads-a-source-the-person-was-refused',
    edits: [{
      file: 'services/api/src/investigations/source-access.ts',
      find: 'if (source === undefined || decision?.allowed !== true) return refuse(call, source !== undefined);',
      replace: 'if (source === undefined || decision === undefined) return refuse(call, source !== undefined);',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search while what the person may see changes',
      title: 'delivers nothing from a source the person was refused while it ran',
      failure: 'expected 200 to be 404',
    }],
  },
  {
    id: 'gate-reads-for-a-refused-person',
    edits: [{
      file: 'services/api/src/gate/authorize.ts',
      find: ' || context.refused === true) throw',
      replace: ') throw',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/gate/search-exact.test.ts',
      suite: 'a search with nothing to read',
      title: 'still refuses a principal the policy refuses without calling the executor',
      failure: 'expected \'ok\' to be \'ACCESS_DENIED\'',
    }],
  },
  {
    id: 'a-person-with-no-role-reaches-a-route',
    edits: [{
      file: 'services/api/src/identity/request-principal.ts',
      find: 'if (principal.role === null && request.routeOptions.config.withoutRole !== true) {',
      replace: 'if (principal.role === undefined && request.routeOptions.config.withoutRole !== true) {',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search by a person with no role',
      title: 'is refused at the route, with no read',
      failure: "to deeply equal [ 403, 'ACCESS_DENIED'",
    }],
  },
  {
    id: 'gate-validates-without-the-hidden-types',
    edits: [{
      file: 'services/api/src/gate/gate.ts',
      find: 'allowlist: deps.allowlistFor(request.sourceId, restriction),',
      replace: 'allowlist: deps.allowlistFor(request.sourceId),',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'refuses a target of a type hidden from the person and reads no data',
      failure: 'expected 1 to be +0',
    }],
  },
  {
    id: 'statements-leave-out-the-hidden-labels',
    edits: [{
      file: 'services/api/src/gate/render.ts',
      find: '(allowlist.hidden?.labels ?? []).map',
      replace: '([] as readonly string[]).map',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search by a person a type is hidden from',
      title: 'writes the condition into every branch of every search statement',
      failure: "expected [ 'entity-search', 'n', +0 ]",
    }],
  },
  {
    id: 'returned-rows-are-not-checked-for-hidden-types',
    backstop: true,
    edits: [{
      file: 'services/api/src/gate/execute.ts',
      find: 'holdsHidden(outcome.rows ?? [], context.model.hidden)) {',
      replace: 'holdsHidden([], context.model.hidden)) {',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search by a person a type is hidden from',
      title: 'is refused, with nothing of the record, when a read returns a hidden record its statement should have left out',
      failure: 'expected [ 200, undefined ] to deeply equal',
    }],
  },
  {
    id: 'service-plans-without-the-mask-floor',
    edits: [{
      file: 'services/api/src/investigations/source-access.ts',
      find: 'asked || (decision.maskSensitive && !isRevealed(decision, call.principal, call.sourceId, asked));',
      replace: 'asked;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-pii.test.ts',
      suite: 'the search service for a person the policy masks',
      title: 'plans no personal-data property, though the request asks for no mask',
      failure: "not to contain 'ownerName'",
    }],
  },
  {
    id: 'gate-reads-without-the-mask-floor',
    edits: [{
      file: 'services/api/src/gate/gate.ts',
      find: 'mask: (policyMasks && !revealed) || (!system && request.mask === true),',
      replace: 'mask: !system && request.mask === true,',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'masks the rows for a person the policy masks, though the request asks for no mask',
      failure: "to match object { masked: true, maskedBy: 'policy' }",
    }],
  },
  {
    id: 'role-policy-masks-nothing',
    edits: [{
      file: 'ee/policy/src/role-policy.ts',
      find: 'maskSensitive: true,',
      replace: 'maskSensitive: false,',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'masks the rows for a person the policy masks, though the request asks for no mask',
      failure: "to match object { masked: true, maskedBy: 'policy' }",
    }],
  },
  {
    id: 'gate-does-not-redact-masked-values',
    edits: [{
      file: 'services/api/src/gate/redact/index.ts',
      find: 'if (!context.mask) return',
      replace: 'if (context.mask !== undefined) return',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-pii.test.ts',
      suite: 'a masked field is not an oracle for the search',
      title: 'finds an entity by a property that is not personal data while masked, with its personal-data properties masked',
      failure: "value: 'Ana Silva', dataClass: 'text', masked: false",
    }],
  },
  {
    id: 'a-masked-search-plans-personal-data-properties',
    edits: [{
      file: 'services/api/src/search/searchable.ts',
      find: '!(mask && entity.pii.includes(property))',
      replace: '!(mask && property === \'\')',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-pii.test.ts',
      suite: 'the search service for a person the policy masks',
      title: 'plans no personal-data property, though the request asks for no mask',
      failure: "not to contain 'ownerName'",
    }, {
      path: 'search',
      file: 'services/api/src/search/search-more.test.ts',
      suite: 'the next pages of one group',
      title: 'names no personal-data property on an exact page of a masked search',
      failure: 'expected 400 to be 200',
    }],
  },
  {
    id: 'gate-accepts-a-target-on-a-masked-property',
    edits: [{
      file: 'services/api/src/gate/validate.ts',
      find: 'if (context.mask && context.refused !== true) {',
      replace: 'if (context.mask && context.refused === undefined && context.mask === undefined) {',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/gate/search-prefix.test.ts',
      suite: 'a prefix search that asks for masking',
      title: 'refuses a target that names a personal-data property, reads nothing and records it as refused',
      failure: "expected 'ok' to be 'INVALID_REQUEST'",
    }],
  },
  {
    id: 'a-cursor-outlives-the-policy-version',
    edits: [{
      file: 'services/api/src/gate/cursor/codec.ts',
      find: 'payload.pv === binding.policyVersion &&',
      replace: '',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'refuses the cursor of a page made under another version of the policy for the person, and reads no data',
      failure: "expected 'ok' to be 'CURSOR_INVALIDATED'",
    }],
  },
  {
    id: 'derived-rules-may-end-at-a-hidden-type',
    edits: [{
      file: 'services/api/src/mapping/narrow.ts',
      find: '[rule.from, rule.to, ...rule.via].some(',
      replace: '[].some(',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search by a person a type is hidden from',
      title: 'names with a hit that stays shown no derived rule that ends at a hidden type',
      failure: "not to contain 'held-then-stored'",
    }],
  },
  {
    id: 'search-answers-without-asking-again',
    edits: [{
      file: 'services/api/src/search/search-service.ts',
      find: '    await holdToView();\n    return answer;',
      replace: '    return answer;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search while what the person may see changes',
      title: 'sends no records and no rule names once the access differs after the last read',
      failure: 'expected 200 to be 409',
    }],
  },
  {
    id: 'gate-reads-for-another-view-than-planned',
    edits: [{
      file: 'services/api/src/gate/gate.ts',
      find: 'if (viewChanged(request.plannedFrom, context)) throw',
      replace: 'if (false && viewChanged(request.plannedFrom, context)) throw',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search while what the person may see changes',
      title: 'is refused whichever single question after its first finds a type shown and then hidden again',
      declared: 'is refused whichever single question after its first finds a type %s',
      row: "'shown and then hidden again'",
      failure: 'expected { question: 3, status: 200',
    }],
  },
  {
    id: 'the-mask-floor-of-the-routes-is-gone',
    edits: [{
      file: 'services/api/src/masking/floor.ts',
      find: 'if (person.allowed && !person.maskSensitive) return;',
      replace: 'if (person.allowed) return;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/masking/floor.test.ts',
      suite: 'every route that takes mask, for a person the policy masks',
      title: 'reaches the handler of POST /v1/search/entities with the mask on, whether it was sent off, on or not at all',
      declared: 'reaches the handler of %s with the mask on, whether it was sent off, on or not at all',
      failure: 'expected { body: { kept: 1 }, query: {} } to match object',
    }, {
      path: 'search',
      file: 'services/api/src/masking/floor.test.ts',
      suite: 'every route that takes mask, for a person the policy masks',
      title: 'reaches the handler of POST /v1/search/entities/more with the mask on, whether it was sent off, on or not at all',
      declared: 'reaches the handler of %s with the mask on, whether it was sent off, on or not at all',
      failure: 'expected { body: { kept: 1 }, query: {} } to match object',
    }],
  },
  {
    id: 'degree-properties-are-not-withheld',
    edits: [{
      file: 'services/api/src/mapping/narrow.ts',
      find: 'const degreeNames = degreeNamesOf(source);',
      replace: 'const degreeNames = new Set<string>();',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-degree-hidden-types.test.ts',
      suite: 'search, type-ahead and filtering by a person a type is hidden from, over a precomputed degree',
      title: 'targets no degree property in a search, its related records and facets included',
      declared: 'targets no degree property in %s, its related records and facets included',
      row: "'a search'",
      failure: 'n.`owned` IN [$text, $textInteger]',
    }],
  },
  {
    id: 'hidden-entity-types-stay-in-the-mapping',
    edits: [{
      file: 'services/api/src/mapping/narrow.ts',
      find: 'entities: source.entities.filter((entity) => !hiddenEntityTypes.has(entity.type)).map(',
      replace: 'entities: source.entities.map(',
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
    id: 'relationships-of-a-hidden-type-stay-in-the-mapping',
    edits: [{
      file: 'services/api/src/mapping/narrow.ts',
      find: ' && !hiddenEntityTypes.has(row.from) && !hiddenEntityTypes.has(row.to));',
      replace: ');',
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
    id: 'a-shared-label-hides-only-the-restricted-type',
    edits: [{
      file: 'services/api/src/mapping/narrow.ts',
      find: 'labels.has(entity.label)).map((entity) => entity.type)',
      replace: 'restricted.has(entity.type)).map((entity) => entity.type)',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search by a person a type is hidden from, where another type has its label',
      title: 'answers a filter on the other type as one on a type the source does not declare, and reads nothing',
      failure: 'expected [ 200, undefined ] to deeply equal [ 400,',
    }],
  },
  {
    id: 'returned-rows-are-not-checked-for-hidden-relationships',
    backstop: true,
    edits: [{
      file: 'services/api/src/gate/hidden.ts',
      find: 'return hidden.relationshipTypes.has(value.type);',
      replace: 'return false;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search by a person a type is hidden from',
      title: 'fails the group of a read that returns a relationship of a restricted type its statement should have left out',
      failure: 'expected [ 200, [] ] to deeply equal',
    }],
  },
  {
    id: 'a-filter-may-name-a-hidden-type',
    edits: [{
      file: 'services/api/src/search/search-service.ts',
      find: "if ((request.entityTypes ?? []).some((type) => !source.entities.some((entity) => entity.type === type))) throw new AppError('INVALID_REQUEST');\n      const types",
      replace: 'const types',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search by a person a type is hidden from',
      title: 'refuses a filter on a hidden type as it refuses one on a type the source does not declare',
      failure: 'expected [ [ 200, undefined ]',
    }],
  },
  {
    id: 'a-next-page-may-pair-with-a-hidden-record',
    edits: [{
      file: 'services/api/src/search/search-service.ts',
      find: ' || !source.entities.some((entity) => entity.type === ref.entityType)',
      replace: '',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search by a person a type is hidden from',
      title: 'refuses a next page asked with an exact match of a hidden type, before any read',
      failure: 'expected [ 200, undefined ] to deeply equal [ 400,',
    }],
  },
  {
    id: 'gate-names-no-refusal-for-a-hidden-reference',
    edits: [{
      file: 'services/api/src/gate/validate.ts',
      find: 'if (context.allowlist.hidden === undefined) return;',
      replace: 'return;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'records as denied a context read that names a record of a hidden type, and reads no data',
      failure: "expected 'INVALID_REQUEST' to be 'NOT_FOUND'",
    }],
  },
  {
    id: 'the-next-type-ahead-page-is-given-to-a-masked-person',
    edits: [{
      file: 'services/api/src/search/search-service.ts',
      find: 'if (planned.mask === true || request.property !== undefined',
      replace: 'if (request.property !== undefined',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/graph/changing-mask-reads.test.ts',
      suite: 'a search of a person masked on the source and not by the masking floor',
      title: 'refuses the next page of the type-ahead group before any read',
      failure: 'to have a length of',
    }],
  },
  {
    id: 'the-type-ahead-group-is-given-to-a-masked-person',
    edits: [{
      file: 'services/api/src/search/search-service.ts',
      find: '(typeahead || masked || narrowedScope',
      replace: '(typeahead || narrowedScope',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-pii.test.ts',
      suite: 'the search service for a person the policy masks',
      title: 'refuses the type-ahead group before any read is asked of the gate, though the request asks for no mask',
      failure: "expected 'a read was asked' to be 'INVALID_REQUEST'",
    }],
  },
  {
    id: 'masking-may-change-during-a-search',
    edits: [{
      file: 'services/api/src/gate/planned-from.ts',
      find: '(from.mask !== undefined && from.mask !== now.mask) ||',
      replace: '',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'refuses a read planned under masking that no longer holds, and reads no data',
      failure: "expected 'ok' to be 'CONFLICT'",
    }],
  },
  {
    id: 'values-are-read-with-no-reveal-on-record',
    edits: [{
      file: 'services/api/src/masking/reveal-permit.ts',
      find: 'return permit?.sourceId === sourceId && permit.policyVersion === policyVersion;',
      replace: 'return true;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'masks the rows for a person who may reveal and has no reveal on record',
      failure: 'to match object { masked: true }',
    }],
  },
  {
    id: 'a-failed-search-answers-without-asking-again',
    edits: [{
      file: 'services/api/src/search/search-service.ts',
      find: '      await holdToView();\n      throw error;',
      replace: '      throw error;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search while what the person may see changes',
      title: 'answers a search that fails as a whole as a change when the access differs by then',
      failure: 'expected 503 to be 409',
    }, {
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search while what the person may see changes',
      title: 'answers a next page of exact that fails as a whole the same way',
      declared: 'answers a next page of %s that fails as a whole the same way',
      row: "['exact', 'entity-search']",
      failure: 'expected 503 to be 409',
    }],
  },
  {
    id: 'the-schema-is-read-for-another-view-than-planned',
    edits: [{
      file: 'services/api/src/gate/gate.ts',
      find: 'if (plannedFrom !== undefined && restrictionKeyOf(plannedFrom.restriction) !== restrictionKeyOf(narrowedBy)) throw',
      replace: 'if (false) throw',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-hidden-types.test.ts',
      suite: 'a search while what the person may see changes',
      title: 'refuses the next page of exact the same way when a type is shown and then hidden again',
      declared: 'refuses the next page of %s the same way when a type is %s',
      row: "'shown and then hidden again'",
      failure: 'expected { question: 2, status: 200',
    }],
  },
  {
    id: 'a-cursor-serves-another-person',
    edits: [{
      file: 'services/api/src/gate/cursor/codec.ts',
      find: 'payload.p === binding.principal &&',
      replace: '',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'refuses the cursor of a page made for another person of the same role and grants, and reads no data',
      failure: "expected 'ok' to be 'CURSOR_INVALIDATED'",
    }],
  },
  {
    id: 'a-cursor-outlives-its-masking',
    edits: [{
      file: 'services/api/src/gate/validate.ts',
      find: 'filterHash: filterHashOf({ params: parsed.data, mask: context.mask }, references.filterHash),',
      replace: 'filterHash: filterHashOf({ params: parsed.data, mask: false }, references.filterHash),',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-policy.test.ts',
      suite: 'a search at the gate',
      title: 'refuses the cursor of a page read unmasked when the next page asks for the mask, and reads no data',
      failure: "expected 'ok' to be 'CURSOR_INVALIDATED'",
    }],
  },
  {
    id: 'hits-with-no-usable-stable-id-are-not-masked',
    edits: [{
      file: 'services/api/src/gate/redact/index.ts',
      find: 'return entity === undefined ? { ...hit, masked: false } : maskUnreferenced(hit, entity, limit, context.maskedBy);',
      replace: 'return hit;',
    }],
    cases: [{
      path: 'search',
      file: 'services/api/src/search/search-unreferenced.test.ts',
      suite: 'a search hit whose stable ID cannot be used',
      title: 'has its personal-data properties and its title masked as a node is, when the search asks for masking',
      failure: "value: 'Owner 1', dataClass: 'text', masked: false",
    }],
  },
];
