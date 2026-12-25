import { createHash, createHmac } from 'node:crypto';
import { SENSITIVE_TITLE_KEY, type PiiClass } from '@neburyx/contracts';
import type { EntityModel, SourceModel } from './model.js';

/**
 * The property keys the mapping marks `pii` for each entity type of a source (the keys the gate masks when masking is asked), with the title as `SENSITIVE_TITLE_KEY` for a type whose title is built from such a key. A type with none is absent; a
 * relationship has none. Keys only: the capability gives a caller what is sensitive and never a value.
 */
export function sensitiveKeysOf(source: SourceModel | undefined): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const entity of source?.entities ?? []) {
    const keys = [...new Set([...entity.pii, ...(entity.titleUsesPii ? [SENSITIVE_TITLE_KEY] : [])])].sort();
    if (keys.length > 0) out.set(entity.type, keys);
  }
  return out;
}

/** A fingerprint of the sensitive keys of every entity type of a source (those with none included): it changes when any key is added or removed for any type, and when a type is added or removed. */
export function sensitivityVersionOf(source: SourceModel | undefined): string {
  const types = (source?.entities ?? []).map((entity) => [entity.type, [...new Set([...entity.pii, ...(entity.titleUsesPii ? [SENSITIVE_TITLE_KEY] : [])])].sort()] as const).sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0));
  return `sv1:${createHash('sha256').update(JSON.stringify(types), 'utf8').digest('hex')}`;
}

/** One property the mapping marks `pii`: its entity type, that type's label, the property and the class of its mask, `null` where the mapping gives none. */
export type PersonalMark = readonly [type: string, label: string, property: string, piiClass: PiiClass | null];

/** Every `pii` mark of the entity types of a source, sorted by type and then property, so that the order of the file changes nothing. */
export function personalMarksOf(entities: readonly EntityModel[]): readonly PersonalMark[] {
  return [...entities]
    .sort((first, second) => (first.type < second.type ? -1 : 1))
    .flatMap((entity) => [...entity.pii].sort().map((property) => [entity.type, entity.label, property, entity.piiClasses?.[property] ?? null] as const));
}

/** Raised by a release that changes what the same marks mask, so that what was made before it counts as made under other marks. */
export const MARK_REVISION = 1;

/** What names the marks in a policy version: 16 hex digits of a keyed hash, so that the marked types and properties cannot be guessed from a version a person is sent. */
export function markDigestOf(key: Buffer, revision: number, marks: readonly PersonalMark[]): string {
  return createHmac('sha256', key).update(JSON.stringify([revision, marks])).digest('hex').slice(0, 16);
}
