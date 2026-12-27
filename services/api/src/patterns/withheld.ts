import { patternDefinitionSchema, type PatternAvailability, type PatternProblem } from '@neburyx/contracts';
import type { PatternRow } from '../db/patterns-repository.js';
import type { SourceView } from '../gate/source-view.js';
import { availabilityOf } from './availability.js';
import { validatePattern } from './validate.js';

/** The problems that say a definition names a type, a row or a property the source does not have. */
const NAMING_CODES: readonly PatternProblem['code'][] = ['unknown-entity-type', 'unknown-relationship-type', 'relationship-does-not-join', 'unknown-property'];

/**
 * Whether a stored pattern is withheld from a person with a narrowed view: it names an entity type, a relationship type or row, a property, or a preset that the view does not declare. A view leaves out a property of a type it keeps where the
 * property holds a precomputed degree. What was never declared is judged like what is left out, so the answer tells the two apart for nobody. A definition that no longer reads as one is withheld too, since what it names cannot be told. A person who sees the whole source has no withheld pattern.
 */
export function isWithheld(row: PatternRow, view: SourceView): boolean {
  if (view.restriction === undefined) return false;
  const { source } = view;
  if (row.anchorEntityType !== null && !source.entities.some((entity) => entity.type === row.anchorEntityType)) return true;
  if (row.kind !== 'definition') return !source.presets.some((preset) => preset.id === row.presetId);
  if (!patternDefinitionSchema.safeParse(row.definition).success) return true;
  return validatePattern(row.definition, source, { mask: false }).some((problem) => NAMING_CODES.includes(problem.code));
}

/** Why a withheld pattern cannot run: the codes and paths a type the source does not declare gives. */
export function withheldAvailability(row: PatternRow, view: SourceView): Extract<PatternAvailability, { status: 'unavailable' }> {
  const found = availabilityOf(row, view.source);
  return found.status === 'unavailable' ? found : { status: 'unavailable', reasons: [{ code: 'unknown-entity-type' }] };
}
