import type { AssistantDescriptionCitation, SummarySentence, TypeDescriptions } from '@neburyx/contracts';
import { descriptionHoldsVerdict, type HostDescription } from '@neburyx-kit/grounded-answers';
import type { AssembledText } from '../case-summary/assemble.js';
import { namesHidden } from '../case-summary/withheld-names.js';

/** The most meaning lines one call carries; the types of the elements come first, then the types the message names. */
const TYPE_LINES_MAX = 40;

/** The meaning lines of one call: the lines by key, the section of the values that lists them, and the keys. Empty when no type that matters has a description. */
export interface TypeLines {
  readonly lines: ReadonlyMap<string, string>;
  readonly section: string;
  readonly keys: ReadonlySet<string>;
  /** What each line is about, by key, for the citation the server writes. */
  readonly entries: ReadonlyMap<string, Omit<AssistantDescriptionCitation, 'key' | 'kind'>>;
  /** The types in play that have no description, by every name the model may use for them (lower case), to the name of the profile. */
  readonly undescribed: ReadonlyMap<string, string>;
  /** The profile names of the types the router said the analyst also asked the meaning of, matched exactly and kept when they have no description to show: the server adds the fixed sentence for them to the answer. */
  readonly named: readonly string[];
}

const NO_TYPE_LINES: TypeLines = { lines: new Map(), section: '', keys: new Set(), entries: new Map(), undescribed: new Map(), named: [] };

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (message: string, name: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped(name)}(?![\\p{L}\\p{N}_-])`, 'iu').test(message);

/** The entity types and the relationship types of the elements of the text sent. */
function typesOf(assembled: AssembledText | undefined): { readonly entities: string[]; readonly relationships: string[] } {
  const entities = new Set<string>();
  const relationships = new Set<string>();
  for (const element of assembled?.keys.values() ?? []) {
    if (element.kind === 'entity') entities.add(element.ref.entityType);
    else if ('type' in element.ref) relationships.add(element.ref.type);
    else if ('aggregate' in element.ref) relationships.add(element.ref.aggregate.type);
  }
  return { entities: [...entities], relationships: [...relationships] };
}

/**
 * The meaning lines of the call, chosen by the server and never by the model: the descriptions of the entity types and relationship types of the elements sent, and of the types the message names (by type, label or
 * display name). One line each, numbered m1, m2, ...: `m1: entity type Account: "..."`, the description written as a JSON string. With no description to send, nothing is added and the values are as they were.
 * The types in play that have no description are kept apart, by every name the model may use for them, so that a reply that says a type has no description can be read.
 */
/** The descriptions the server will show: a description that holds a word of the verdict list is dropped, and its type is one with no description. */
export function usableDescriptions(descriptions: TypeDescriptions): TypeDescriptions {
  return {
    entityTypes: descriptions.entityTypes.map(({ description, ...rest }) => (description === undefined || descriptionHoldsVerdict(description, [rest.type, rest.label, rest.displayName]) ? rest : { ...rest, description })),
    relationshipTypes: descriptions.relationshipTypes.map(({ description, ...rest }) => (description === undefined || descriptionHoldsVerdict(description, [rest.type]) ? rest : { ...rest, description })),
  };
}

/** The type catalog as the model may be told of it: a description that names what is hidden from the person is left out whole, and a type whose display name does is named by its identifier. */
export function tellableDescriptions(descriptions: TypeDescriptions | undefined, hiddenNames: readonly string[] | undefined): TypeDescriptions | undefined {
  if (descriptions === undefined || hiddenNames === undefined) return descriptions;
  const told = <T extends { readonly description?: string }>({ description, ...rest }: T) => (description === undefined || namesHidden(description, hiddenNames) ? rest : { ...rest, description });
  return {
    entityTypes: descriptions.entityTypes.map((entity) => ({ ...told(entity), displayName: namesHidden(entity.displayName, hiddenNames) ? entity.type : entity.displayName })),
    relationshipTypes: descriptions.relationshipTypes.map(told),
  };
}

export function typeLinesOf(offered: TypeDescriptions | undefined, assembled: AssembledText | undefined, message: string, askedTypes: readonly string[] = [], contextEntityTypes: readonly string[] = []): TypeLines {
  if (offered === undefined) return NO_TYPE_LINES;
  const descriptions = usableDescriptions(offered);
  const present = typesOf(assembled);
  for (const type of contextEntityTypes) if (!present.entities.includes(type)) present.entities.push(type);
  const inPlay: { readonly kind: 'entity' | 'relationship'; readonly name: string; readonly aliases: readonly string[]; readonly description: string | undefined }[] = [];
  const add = (kind: 'entity' | 'relationship', name: string, aliases: readonly string[], description: string | undefined): void => {
    if (!inPlay.some((held) => held.kind === kind && held.name === name)) inPlay.push({ kind, name, aliases, description });
  };
  const entities = descriptions.entityTypes.map((entity) => ({ ...entity, aliases: [entity.type, entity.label, entity.displayName] }));
  for (const entity of entities) if (present.entities.includes(entity.type)) add('entity', entity.displayName, entity.aliases, entity.description);
  for (const relationship of descriptions.relationshipTypes) if (present.relationships.includes(relationship.type)) add('relationship', relationship.type, [relationship.type], relationship.description);
  for (const entity of entities) if (entity.aliases.some((name) => mentions(message, name))) add('entity', entity.displayName, entity.aliases, entity.description);
  for (const relationship of descriptions.relationshipTypes) if (mentions(message, relationship.type)) add('relationship', relationship.type, [relationship.type], relationship.description);
  const described = inPlay.flatMap((type) => (type.description === undefined ? [] : [{ ...type, description: type.description }])).slice(0, TYPE_LINES_MAX);
  const undescribed = new Map<string, string>();
  const describedNames = new Set(described.flatMap((type) => type.aliases.map((alias) => alias.toLowerCase())));
  for (const type of inPlay) if (type.description === undefined) for (const alias of type.aliases) if (!describedNames.has(alias.toLowerCase())) undescribed.set(alias.toLowerCase(), type.name);
  // the types the router said the analyst also asked the meaning of, matched exactly (type, label or display name, whatever the case) and kept when the mapping has no description to show
  const asked = new Set(askedTypes.map((name) => name.trim().toLowerCase()));
  const named = [
    ...descriptions.entityTypes.filter((entity) => entity.description === undefined && [entity.type, entity.label, entity.displayName].some((name) => asked.has(name.toLowerCase()))).map((entity) => entity.displayName),
    ...descriptions.relationshipTypes.filter((relationship) => relationship.description === undefined && asked.has(relationship.type.toLowerCase())).map((relationship) => relationship.type),
  ];
  if (described.length === 0 && undescribed.size === 0 && named.length === 0) return NO_TYPE_LINES;
  const lines = new Map(described.map((line, index) => [`m${index + 1}`, `m${index + 1}: ${line.kind} type ${line.name}: ${JSON.stringify(line.description)}`] as const));
  const entries = new Map(described.map((line, index) => [`m${index + 1}`, { typeKind: line.kind, type: line.name, description: line.description }] as const));
  const section = lines.size === 0 ? '' : `\n\nWhat the types mean (plain descriptions the operator wrote; cite an m line to say what a type means, never as evidence about a record):\n${[...lines.values()].join('\n')}`;
  return { lines, keys: new Set(lines.keys()), entries, undescribed, named, section };
}

/** The profile names the fixed sentence is about: those the model named (when its accepted reply did) and the types the message names that have no description, once each, in that order. */
export function undescribedOf(fromModel: readonly string[] | undefined, typeLines: TypeLines): readonly string[] {
  return [...new Set([...(fromModel ?? []), ...typeLines.named])];
}

/** The fixed sentence of a question about types the mapping does not describe, written from the names of the profile and never from the model's words. */
export function noDescriptionSentence(names: readonly string[]): string {
  if (names.length === 1) return `The mapping has no description for ${names[0] ?? ''}, so I cannot say what it means.`;
  return `The mapping has no description for ${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}, so I cannot say what they mean.`;
}

/**
 * The profile names of the types a reply says have no description, once each, in the order the reply gave them; undefined when the reply names nothing, or names a type that is not in play or has a description. A name
 * matches the type, the label or the display name, whatever its case. A name is looked up, never used as a key of an object.
 */
export function undescribedNamesOf(requested: readonly string[], typeLines: TypeLines): readonly string[] | undefined {
  if (requested.length === 0 || requested.length > TYPE_LINES_MAX) return undefined;
  const found: string[] = [];
  for (const requestedName of requested) {
    const name = typeLines.undescribed.get(requestedName.trim().toLowerCase());
    if (name === undefined) return undefined;
    if (!found.includes(name)) found.push(name);
  }
  return found;
}

/** The meaning lines as typed evidence: each with its key, its line and the identifier its entry already holds. */
export const descriptionsOf = (typeLines: TypeLines): HostDescription[] =>
  [...typeLines.lines].flatMap(([key, line]) => {
    const entry = typeLines.entries.get(key);
    return entry === undefined ? [] : [{ id: `${entry.typeKind}:${entry.type}`, key, line }];
  });

/** The citations of the meaning lines the kept sentences cite, once each in the order cited: what the server wrote into the call, never what the model wrote. */
export function descriptionCitationsOf(kept: readonly SummarySentence[], typeLines: TypeLines): AssistantDescriptionCitation[] {
  const seen = new Set<string>();
  const out: AssistantDescriptionCitation[] = [];
  for (const key of kept.flatMap((sentence) => sentence.cites)) {
    const entry = typeLines.entries.get(key);
    if (entry === undefined || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, kind: 'description', ...entry });
  }
  return out;
}

/** The profile names of a reply that is exactly `{"noDescription":["<Type>", ...]}` and names only types in play that have no description; undefined for any other reply. */
export function noDescriptionReplyOf(text: string, typeLines: TypeLines): readonly string[] | undefined {
  if (typeLines.undescribed.size === 0) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json) || Object.keys(json).join() !== 'noDescription') return undefined;
  const named = (json as { readonly noDescription?: unknown }).noDescription;
  if (!Array.isArray(named) || !named.every((name): name is string => typeof name === 'string')) return undefined;
  return undescribedNamesOf(named, typeLines);
}
