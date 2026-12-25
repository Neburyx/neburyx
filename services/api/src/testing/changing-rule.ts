import type { TypeRestriction } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { declaredTypesIn } from '../identity/source-decision.js';
import type { MappingModel } from '../mapping/model.js';
import { TEST_REFERENCE_KEYS } from './gate.js';

/** The role policy under a rule, the same for every role and source, that a test changes between two requests as a restart with another file does. */
export function changingRule(mapping: MappingModel, first?: TypeRestriction) {
  let hidden = first;
  return {
    policy: createRolePolicy({ typeRestrictionsOf: () => hidden }),
    declaredTypesOf: declaredTypesIn(mapping, TEST_REFERENCE_KEYS.ruleVersion),
    change: (next?: TypeRestriction): void => void (hidden = next),
  };
}
