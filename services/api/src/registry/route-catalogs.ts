import type { ConfigureContext, ExtensionRequest, HiddenTypes, ReadingDecision } from '@neburyx/contracts';
import { AppError, RulesRefusal } from '../errors.js';
import { sourceViewOf, type SourceView } from '../gate/source-view.js';
import { readingTogether, type DeclaredTypesOf } from '../identity/source-decision.js';
import type { EntityModel, MappingModel, RelationshipModel, SourceModel } from '../mapping/model.js';
import { declaredProperties, relationshipProjection } from '../mapping/projection.js';
import { packPatternsOf } from '../mapping/pack-patterns.js';
import { analysisRolesOf, relationshipEndsOf, screeningRolesOf } from '../mapping/roles.js';
import { typeRestrictionsIn } from '../mapping/type-rules.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { typeDescriptionsOf } from './profile.js';
import { describedSource, describedView } from './readable-sources.js';

/** What a route of an extension may offer about a source: the names and descriptions of its types, roles, patterns and relationship ends, and what of the source is hidden from the person. */
export type RouteCatalogs = Required<Pick<ExtensionRequest, 'typeDescriptions' | 'screeningRoles' | 'analysisRoles' | 'packPatterns' | 'relationshipEnds' | 'hiddenTypes'>>;

/** The names and labels the mapping gives the properties of an entity type, and of a relationship type. */
const entityPropertyWords = (entity: EntityModel): string[] => [...declaredProperties(entity), ...Object.values(entity.propertyDisplay ?? {}).flatMap((display) => display.label ?? [])];
const relationshipPropertyWords = (relationship: RelationshipModel): string[] => [...relationshipProjection(relationship), ...(relationship.sortable ?? []), ...Object.keys(relationship.kinds ?? {}), ...Object.keys(relationship.propertyDisplay ?? {}), ...Object.values(relationship.propertyDisplay ?? {}).flatMap((display) => display.label ?? [])];

/** The words only the hidden types have for a property: one a shown type has too says nothing of them. */
function hiddenPropertyWords(source: SourceModel, view: SourceView | undefined, hiddenEntities: readonly EntityModel[], hiddenRelationships: readonly string[]): string[] {
  const shown = new Set([...(view?.source.entities.flatMap(entityPropertyWords) ?? []), ...(view?.source.relationships.flatMap(relationshipPropertyWords) ?? [])]);
  const hidden = [...hiddenEntities.flatMap(entityPropertyWords), ...source.relationships.filter((relationship) => hiddenRelationships.includes(relationship.type)).flatMap(relationshipPropertyWords)];
  return hidden.filter((word) => !shown.has(word));
}

/** The types of the source that the view does not hold; with no view, all of them. A relationship type is hidden when no relationship of that type is left. */
function hiddenTypesOf(source: SourceModel, view: SourceView | undefined): HiddenTypes | undefined {
  if (view !== undefined && view.restriction === undefined) return undefined;
  const seenEntities = new Set(view?.source.entities.map((entity) => entity.type));
  const seenRelationships = new Set(view?.source.relationships.map((relationship) => relationship.type));
  const entities = source.entities.filter((entity) => !seenEntities.has(entity.type));
  const relationshipTypes = [...new Set(source.relationships.map((relationship) => relationship.type))].filter((type) => !seenRelationships.has(type));
  const names = [...entities.flatMap((entity) => [entity.type, entity.label, ...(entity.display.name === undefined ? [] : [entity.display.name])]), ...relationshipTypes, ...hiddenPropertyWords(source, view, entities, relationshipTypes)];
  const shown = { entityTypes: [...seenEntities].filter((type) => type !== undefined), relationshipTypes: [...seenRelationships].filter((type) => type !== undefined), derivedRules: view?.source.derived.map((rule) => rule.id) ?? [] };
  return { entityTypes: entities.map((entity) => entity.type), relationshipTypes, names: [...new Set(names)], shown };
}

/** What is hidden of one source from the person as they are now; every type of it for a source they may not read. A policy that cannot be asked rejects. */
export async function hiddenTypesNowOf(policy: PolicyProvider, mapping: MappingModel, principal: Principal, sourceId: string, declaredTypesOf?: DeclaredTypesOf): Promise<HiddenTypes | undefined> {
  const source = mapping.sources.find((candidate) => candidate.id === sourceId);
  if (source === undefined) return undefined;
  const { view, policyUnavailable } = await describedSource(policy, mapping, principal, sourceId, declaredTypesOf);
  if (policyUnavailable) throw new AppError('INTERNAL_ERROR');
  return hiddenTypesOf(source, view);
}

/** The roles the sign-in code's policy gives the `ai` capability. That policy is loaded after the extension is configured, so they are named here, and a test holds the two together. */
const AI_ROLES = ['administrator', 'investigator'] as const;

/** For each source, what `hiddenTypes` would say to a person of each role that may use the AI features and from whom the source's type rule hides something. */
export function hiddenTypesByAiRole(mapping: MappingModel): NonNullable<ConfigureContext['hiddenTypesByRole']> {
  const restrictionOf = typeRestrictionsIn(mapping);
  return Object.fromEntries(
    mapping.sources.flatMap((source) => {
      const byRole = AI_ROLES.flatMap((role) => {
        const restriction = restrictionOf(source.id, role);
        const hidden = restriction === undefined ? undefined : hiddenTypesOf(source, sourceViewOf(source, restriction));
        return hidden === undefined ? [] : [[role, hidden] as const];
      });
      return byRole.length === 0 ? [] : [[source.id, Object.fromEntries(byRole)] as const];
    }),
  );
}

/** What a reading under this view may name of a source: the names of its types as the person sees them, and what is hidden of it. */
export function namesOfView(source: SourceModel, view: SourceView): Pick<ReadingDecision, 'hiddenTypes' | 'typeDescriptions'> {
  return { hiddenTypes: hiddenTypesOf(source, view), typeDescriptions: typeDescriptionsOf(view.source) };
}

/**
 * The catalogs of one request, made from the person's view of each source as the request begins, so that nothing a route offers names a type the person may not see. A source the person may not read, and one the policy cannot answer for,
 * gives nothing, as a source that is not configured does. Where the record of the type rules refuses a source, asking for one of its catalogs throws that refusal: it says nothing about what the person may see.
 */
export async function routeCatalogsFor(policy: PolicyProvider, mapping: MappingModel, principal: Principal, declaredTypesOf: DeclaredTypesOf | undefined): Promise<RouteCatalogs> {
  const views = new Map<string, SourceView>();
  const refused = new Map<string, RulesRefusal>();
  const declared = readingTogether(declaredTypesOf, mapping.sources.map((source) => source.id));
  await Promise.all(
    mapping.sources.map(async ({ id }) => {
      const view = await describedView(policy, mapping, principal, id, declared).catch((error: unknown) => {
        if (error instanceof RulesRefusal) refused.set(id, error);
        return undefined;
      });
      if (view !== undefined) views.set(id, view);
    }),
  );
  const viewOf = (sourceId: string): SourceView | undefined => {
    const refusal = refused.get(sourceId);
    if (refusal !== undefined) throw refusal;
    return views.get(sourceId);
  };
  const seen = (sourceId: string): SourceModel | undefined => viewOf(sourceId)?.source;
  return {
    typeDescriptions: (sourceId) => typeDescriptionsOf(seen(sourceId)),
    screeningRoles: (sourceId) => screeningRolesOf(seen(sourceId)),
    analysisRoles: (sourceId) => analysisRolesOf(seen(sourceId)),
    packPatterns: (sourceId) => packPatternsOf(seen(sourceId)),
    relationshipEnds: (sourceId) => relationshipEndsOf(seen(sourceId)),
    hiddenTypes: (sourceId) => {
      const source = mapping.sources.find((candidate) => candidate.id === sourceId);
      return source === undefined ? undefined : hiddenTypesOf(source, viewOf(sourceId));
    },
  };
}
