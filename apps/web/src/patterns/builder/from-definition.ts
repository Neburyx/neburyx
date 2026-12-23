import { FULL_MASK, patternDefinitionSchema, type ExpandFilter, type FilterValue, type PatternDefinition, type SourceProfile } from '@neburyx/contracts';
import type { ConditionRow, WindowDraft } from './conditions.js';
import { EMPTY_DRAFT, type Draft, type StepDraft } from './model.js';

const textOf = (value: FilterValue): string => (typeof value.value === 'string' ? value.value : String(value.value));

/** Whether a property of an entity type is one whose stored values the person was not given; asked only for a stored pattern of a source a policy masks. */
export type Withholds = (entityType: string, property: string) => boolean;

/** Whether a stored condition holds the mask in place of every value, on a property whose values are withheld: the same text in any other definition is a value like another. */
/** What the server withholds: the properties the mapping marks personal, and those of a type it does not name. */
export const withheldBy =
  (profile: SourceProfile | undefined): Withholds =>
  (entityType, property) =>
    profile?.entityTypes.find((candidate) => candidate.type === entityType)?.pii.includes(property) ?? true;

const isWithheld = (arrivesAt: string, filter: ExpandFilter, withholds: Withholds): boolean => {
  const values = filter.op === 'eq' ? [filter.value] : filter.op === 'in' ? filter.values : [filter.from, filter.to].filter((value) => value !== undefined);
  return filter.on === 'neighbor' && withholds(arrivesAt, filter.property) && values.length > 0 && values.every((value) => value.value === FULL_MASK);
};

export const holdsWithheld = (definition: PatternDefinition, withholds: Withholds): boolean => definition.steps.some((step) => (step.conditions ?? []).some((filter) => isWithheld(step.arrivesAt, filter, withholds)));

function rowOf(id: number, filter: ExpandFilter, withheld: boolean): ConditionRow {
  const base = { id, on: filter.on, property: filter.property, op: filter.op, text: '', from: '', to: '' } as const;
  // the mask given in place of a value is never taken for a value to filter on
  if (withheld) return { ...base, kind: 'auto', withheld: true };
  if (filter.op === 'eq') return { ...base, text: textOf(filter.value), kind: filter.value.kind };
  if (filter.op === 'in') return { ...base, text: filter.values.map(textOf).join(', '), kind: filter.values[0]?.kind ?? 'auto' };
  return { ...base, from: filter.from === undefined ? '' : textOf(filter.from), to: filter.to === undefined ? '' : textOf(filter.to), kind: (filter.from ?? filter.to)?.kind ?? 'auto' };
}

const windowOf = (window: NonNullable<PatternDefinition['steps'][number]['window']>): WindowDraft => ('days' in window ? { kind: 'days', text: String(window.days) } : { kind: 'dates', from: window.from, to: window.to });

/**
 * The builder's draft for a stored definition: each condition's values back to the text the editors take, each with the kind it was stored with, and the window to its draft. A definition that no longer passes the schema has no draft to show,
 * and the result says so, so that the builder opens empty with the reasons beside it.
 */
export function fromDefinition(definition: unknown, withholds?: Withholds): { readonly draft: Draft; readonly whole: boolean } {
  const parsed = patternDefinitionSchema.safeParse(definition);
  if (!parsed.success) return { draft: EMPTY_DRAFT, whole: false };
  let next = 1;
  const steps: StepDraft[] = parsed.data.steps.map((step) => {
    const conditions = (step.conditions ?? []).map((filter) => rowOf(next++, filter, withholds !== undefined && isWithheld(step.arrivesAt, filter, withholds)));
    return {
      direction: step.direction,
      arrivesAt: step.arrivesAt,
      relationshipTypes: [...step.relationshipTypes],
      ...(conditions.length === 0 ? {} : { conditions }),
      ...(step.window === undefined ? {} : { window: windowOf(step.window) }),
      ...(step.after === undefined ? {} : { after: step.after }),
      ...(step.within === undefined ? {} : { within: step.within }),
      ...(step.fan === undefined ? {} : { fan: { atLeast: step.fan.atLeast } }),
      ...(step.closesAtAnchor === undefined ? {} : { closesAtAnchor: step.closesAtAnchor }),
    };
  });
  return { draft: { anchorType: parsed.data.anchorType, steps }, whole: true };
}
