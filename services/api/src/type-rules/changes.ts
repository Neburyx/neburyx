import { isDeepStrictEqual } from 'node:util';
import { RULE_ROLES, type EffectiveRule, type EffectiveRules } from '../mapping/type-rules.js';

export type SourceRules = EffectiveRules[string];

/** What a role's rule hides that it did not before, and what it no longer hides. */
interface RoleChange {
  readonly role: (typeof RULE_ROLES)[number];
  readonly hidden: EffectiveRule;
  readonly shown: EffectiveRule;
}

/** A source whose rules differ from the record: the rules it has now, absent where it hides nothing, and the change of each role that differs. */
export interface RuleChange {
  readonly sourceId: string;
  readonly after: SourceRules | undefined;
  readonly roles: readonly RoleChange[];
  /** True where the recorded row could not be read and is replaced. */
  readonly unread?: true;
}

export const rulesOfSource = (rules: EffectiveRules, sourceId: string): SourceRules | undefined => (Object.hasOwn(rules, sourceId) ? rules[sourceId] : undefined);

const NOTHING: EffectiveRule = { entities: [], labels: [], relationships: [] };

const without = (names: readonly string[], others: readonly string[]): readonly string[] => {
  const left = new Set(others);
  return names.filter((name) => !left.has(name));
};

const addedTo = (rule: EffectiveRule, by: EffectiveRule): EffectiveRule => ({ entities: without(by.entities, rule.entities), labels: without(by.labels, rule.labels), relationships: without(by.relationships, rule.relationships) });

/** The sources of `sourceIds` whose rules in the file differ from the record, in the order given. A source that is not named is never one. */
export function ruleChangesOf(recorded: EffectiveRules, file: EffectiveRules, sourceIds: readonly string[]): readonly RuleChange[] {
  return sourceIds.flatMap((sourceId) => {
    const before = rulesOfSource(recorded, sourceId);
    const after = rulesOfSource(file, sourceId);
    const roles = RULE_ROLES.filter((role) => !isDeepStrictEqual(before?.[role], after?.[role])).map((role) => {
      const was = before?.[role] ?? NOTHING;
      const now = after?.[role] ?? NOTHING;
      return { role, hidden: addedTo(was, now), shown: addedTo(now, was) };
    });
    return roles.length === 0 ? [] : [{ sourceId, after, roles }];
  });
}

/** The change that replaces a recorded row that cannot be read. What it held is unknown, so every role is named, with all the source hides now as newly hidden. */
export function replacementOfUnread(file: EffectiveRules, sourceId: string): RuleChange {
  const after = rulesOfSource(file, sourceId);
  const roles = RULE_ROLES.map((role) => ({ role, hidden: after?.[role] ?? NOTHING, shown: NOTHING }));
  return { sourceId, after, roles, unread: true };
}
