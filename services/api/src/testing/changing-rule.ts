import type { TypeRestriction } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { declaredTypesIn } from '../identity/source-decision.js';
import { createLiveMapping } from '../mapping/live.js';
import type { MappingModel } from '../mapping/model.js';
import { TEST_REFERENCE_KEYS } from './gate.js';

/** The role policy under a rule, the same for every role and source, and the personal marks of a mapping, either of which a test changes between two requests as a restart with another file does. */
export function changingRule(mapping: MappingModel, first?: TypeRestriction) {
  let hidden = first;
  const live = createLiveMapping(mapping);
  return {
    policy: createRolePolicy({ typeRestrictionsOf: () => hidden }),
    declaredTypesOf: declaredTypesIn(live, TEST_REFERENCE_KEYS.ruleVersion),
    change: (next?: TypeRestriction): void => void (hidden = next),
    /** Takes the marks of another mapping; the application under test still reads and masks by its own. */
    remark: (next: MappingModel): void => live.replace(next),
  };
}
