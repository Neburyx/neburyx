import { sourceViewOf } from '../gate/source-view.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import { RULE_ROLES, typeRestrictionsIn } from '../mapping/type-rules.js';

/** The source as each role with a rule on it sees it. Empty where nothing is hidden from anybody. */
export function roleViewsOf(mapping: MappingModel, source: SourceModel): readonly SourceModel[] {
  const hiddenFrom = typeRestrictionsIn(mapping);
  return RULE_ROLES.flatMap((role) => {
    const hidden = hiddenFrom(source.id, role);
    return hidden === undefined ? [] : [sourceViewOf(source, hidden).source];
  });
}
