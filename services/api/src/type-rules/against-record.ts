import type { MappingModel } from '../mapping/model.js';
import { effectiveRulesOf, type EffectiveRules } from '../mapping/type-rules.js';
import { ruleChangesOf } from './changes.js';

const RULES_BEFORE_MIGRATE = 'the mapping file has type rules and the database schema is behind this version: run neburyx migrate first';

const differs = (sourceId: string): string =>
  `the type rules of source ${sourceId} differ from the recorded ones: run neburyx type-rules to compare, then neburyx type-rules record and start every process with this file, or start with the file that is recorded`;

/**
 * Why the sources of a file may not be served beside the record, or `undefined` where they may: what a start and a dev reload ask before they write or serve anything.
 * `recorded` is `undefined` where the database has no table of rules yet: nothing was ever recorded, so only a file that hides nothing goes on.
 */
export function whyNotServed(mapping: MappingModel, recorded: EffectiveRules | undefined): string | undefined {
  const file = effectiveRulesOf(mapping);
  if (recorded === undefined) return Object.keys(file).length === 0 ? undefined : RULES_BEFORE_MIGRATE;
  const changes = ruleChangesOf(recorded, file, mapping.sources.map((source) => source.id));
  if (changes.length === 0) return undefined;
  const lines = changes.map(({ sourceId }) => differs(sourceId));
  // such a file hides nothing whatever it was meant to, so a difference is likely the lost section and not a rule
  if (mapping.auth?.mode === undefined) lines.push('this file has no auth.mode, and rules need a sign-in mode');
  return lines.join('\n');
}
