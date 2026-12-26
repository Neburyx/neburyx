import { createRolePolicy } from '@neburyx/ee-policy';
import { parse, stringify } from 'yaml';
import { declaredTypesIn } from '../identity/source-decision.js';
import type { MappingModel } from '../mapping/model.js';
import { typeRestrictionsIn } from '../mapping/type-rules.js';
import type { ReadRecordedRules } from '../type-rules/against-record.js';
import { memoryAppStore, type MemoryAppStore } from './app-store.js';
import { TEST_REFERENCE_KEYS } from './gate.js';
import type { Json } from './mapping.js';
import { USER_BASED } from './totp-key.js';

/** What a mapping file holds beside its sources once it has a rule: a rule needs a sign-in mode. */
const SIGN_IN = { auth: USER_BASED, server: { public_url: 'http://localhost:8080' } };

const asText = (file: unknown): string => stringify(file, { aliasDuplicateObjects: false, blockQuote: false });

/** A mapping file of these sources under a sign-in mode, for a source that has `hidden_types`. */
export const ruledFileOf = (...sources: readonly Json[]): string => asText({ ...SIGN_IN, sources });

export type RuledRole = 'administrator' | 'investigator';

/** What the application puts together from a mapping file that has type rules: the shipped role policy under them, and the declared types its decisions are held to. With `record`, a decision also asks it whether the rules are the recorded ones. */
export const fileRules = (mapping: MappingModel, record?: ReadRecordedRules) => ({
  policy: createRolePolicy({ typeRestrictionsOf: typeRestrictionsIn(mapping) }),
  declaredTypesOf: declaredTypesIn(mapping, TEST_REFERENCE_KEYS.ruleVersion, record),
});

/** What a session holds of a signed-in person of a role who is granted the source. */
export const signedIn = (role: RuledRole, sourceId = 'demo') => ({ role, grantsVersion: 1, grants: [{ sourceId, viewSensitive: false }] });

/** An application store under which every request is made by that person. */
export function storeOf(role: RuledRole, sourceId = 'demo'): MemoryAppStore {
  const store = memoryAppStore();
  return { ...store, localPrincipal: async () => ({ ...(await store.localPrincipal()), ...signedIn(role, sourceId) }) };
}

/** The text of a mapping file with `hidden_types` written on its first source, under a sign-in mode. */
export function withHiddenTypes(text: string, hidden: Json): string {
  const file = parse(text) as { readonly sources: readonly Json[] };
  const [first, ...others] = file.sources;
  return asText({ ...file, ...SIGN_IN, sources: [{ ...first, hidden_types: hidden }, ...others] });
}
