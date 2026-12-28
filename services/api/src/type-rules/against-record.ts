import type { RecordCondition, RecordOfSources } from '../db/type-rules-repository.js';
import { UnrecordedRules, UnreadSourceRules, UnreadTypeRules } from '../errors.js';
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

/** A file that may not be served beside the record; the message is what `whyNotServed` says. */
export class NotServedError extends Error {}

/** `whyNotServed` as the condition of a write made for a file that is about to be served. */
export function servedBesideRecord(mapping: MappingModel): RecordCondition {
  const asked = (recorded: EffectiveRules | undefined): void => {
    const why = whyNotServed(mapping, recorded);
    if (why !== undefined) throw new NotServedError(why);
  };
  return Object.assign(asked, { sourceIds: mapping.sources.map((source) => source.id) });
}

/** Reads what the record holds of some sources as it is now; `undefined` where the database has no table of it yet. */
export type ReadRecordedRules = (sourceIds: readonly string[]) => Promise<RecordOfSources | undefined>;

/** One read for one piece of work over `sourceIds`, made when the first of them is asked about. Any other source is read by itself. */
export function readTogether(sourceIds: readonly string[], read: ReadRecordedRules): ReadRecordedRules {
  const together = new Set(sourceIds);
  let answer: ReturnType<ReadRecordedRules> | undefined;
  return (asked) => (asked.every((sourceId) => together.has(sourceId)) ? (answer ??= read(sourceIds)) : read(asked));
}

/** The comparison of `whyNotServed` for one source of a process that is running: throws unless the rules it holds for the source are the recorded ones now. */
export async function confirmRecorded(mapping: MappingModel, sourceId: string, read: ReadRecordedRules): Promise<void> {
  let record: RecordOfSources | undefined;
  try {
    record = await read([sourceId]);
  } catch {
    throw new UnreadTypeRules();
  }
  if (record?.unreadable.has(sourceId)) throw new UnreadSourceRules();
  heldAsRecorded(mapping, sourceId)(record?.rules);
}

/** What `confirmRecorded` asks, of a record that is already read: the condition of a write a running process makes about a source. */
export function heldAsRecorded(mapping: MappingModel, sourceId: string): RecordCondition {
  const asked = (recorded: EffectiveRules | undefined): void => {
    if (ruleChangesOf(recorded ?? {}, effectiveRulesOf(mapping, sourceId), [sourceId]).length > 0) throw new UnrecordedRules();
  };
  return Object.assign(asked, { sourceIds: [sourceId] });
}

/** Says once for each source, however often it is refused, that the recorded rules are not those of this process. */
export function createUnrecordedNote(logger: { warn(fields: object, message: string): void }): (sourceId: string) => void {
  const said = new Set<string>();
  return (sourceId) => {
    if (said.has(sourceId)) return;
    said.add(sourceId);
    logger.warn({ event: 'source.type_rules_differ', sourceId }, 'the type rules of a source differ from the recorded ones: compare them with neburyx type-rules, then restart this process with the recorded file');
  };
}
