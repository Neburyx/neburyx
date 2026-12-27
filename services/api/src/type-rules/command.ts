import { isDeepStrictEqual } from 'node:util';
import type { AuditSinkContext } from '@neburyx/contracts';
import { STORE_QUERY_TIMEOUT_MS, STORE_STATEMENT_TIMEOUT_MS } from '../app-store.js';
import type { AuditStore } from '../audit/store-sink.js';
import { TYPE_RULES_USAGE } from '../commands.js';
import { ConfigError, parseCommandConfig } from '../config.js';
import { databaseMessage } from '../database-errors.js';
import { createPool } from '../db/pool.js';
import { readRecordedTypeRules } from '../db/type-rules-repository.js';
import { MappingError } from '../mapping/diagnostics.js';
import { loadMappingFile } from '../mapping/load.js';
import type { MappingModel } from '../mapping/model.js';
import { effectiveRulesOf, RULE_ROLES, type EffectiveRule, type EffectiveRules } from '../mapping/type-rules.js';
import { rulesOfSource } from './changes.js';
import { recordRules, type TypeRulesRecorder } from './record.js';

const USAGE_ERROR = 2;
const FAILURE = 1;

interface TypeRulesDatabase {
  recordedRules(sourceIds: readonly string[]): Promise<EffectiveRules>;
  close(): Promise<void>;
}

export interface TypeRulesIo {
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
  /** Opens the application database; the tests give a stand-in. */
  readonly openDatabase?: (url: string) => TypeRulesDatabase;
  /** Opens the application database for `record`; the tests give a stand-in. */
  readonly openRecorder?: (url: string) => TypeRulesRecorder;
  /** Opens the writer of the events of a record; the tests give a stand-in. */
  readonly openAuditStore?: (context: AuditSinkContext) => AuditStore;
}

/** Not the opener of the other commands: that one refuses a database no API has started on, and rules are compared before the first start. */
function openTypeRulesDatabase(url: string): TypeRulesDatabase {
  const pool = createPool(url, () => undefined, { max: 1, statementTimeoutMs: STORE_STATEMENT_TIMEOUT_MS, queryTimeoutMs: STORE_QUERY_TIMEOUT_MS });
  return { recordedRules: (sourceIds) => readRecordedTypeRules(pool, sourceIds), close: () => pool.end() };
}

/**
 * `neburyx type-rules`: prints what the mapping file hides from each role on each of its sources and, with the application database, whether that is what is recorded.
 * It changes nothing. `neburyx type-rules record` records it instead. Neither reads a source or prints an address, login or value. Exit 0 when compared, whatever the outcome, 1 for a refusal or a failure, 2 for a usage error.
 */
export async function runTypeRulesCommand(args: readonly string[], env: Readonly<Record<string, string | undefined>>, io: TypeRulesIo): Promise<number> {
  const recording = args.length === 1 && args[0] === 'record';
  if (args.length > 0 && !recording) {
    io.stderr.write(TYPE_RULES_USAGE);
    return USAGE_ERROR;
  }
  let config;
  try {
    config = parseCommandConfig(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    io.stderr.write(`${error.message}\n`);
    return FAILURE;
  }
  if (config.mappingPath === undefined) {
    io.stderr.write('type-rules needs NEBURYX_CONFIG, the path of the mapping file\n');
    return FAILURE;
  }
  let mapping;
  try {
    mapping = loadMappingFile(config.mappingPath);
  } catch (error) {
    if (!(error instanceof MappingError)) throw error;
    io.stderr.write(`${error.message}\n`);
    return FAILURE;
  }
  if (recording) return recordRules(mapping, config.databaseUrl, io);

  let recorded;
  let failure;
  try {
    const database = (io.openDatabase ?? openTypeRulesDatabase)(config.databaseUrl);
    try {
      recorded = await database.recordedRules(mapping.sources.map((source) => source.id));
    } finally {
      await database.close();
    }
  } catch (error) {
    // only fixed sentences: what the driver says names the address and the login
    failure = databaseMessage(error) ?? 'the recorded rules could not be read\n';
  }
  io.stdout.write(report(mapping, recorded));
  if (failure !== undefined) {
    io.stderr.write(`cannot compare with the recorded rules: ${failure}`);
    return FAILURE;
  }
  return 0;
}

/** `recorded` is absent when there is nothing to compare with. */
function report(mapping: MappingModel, recorded: EffectiveRules | undefined): string {
  const file = effectiveRulesOf(mapping);
  let allRecorded = true;
  const lines = mapping.auth?.mode === undefined ? ['no auth.mode is set, so nothing is hidden: rules need a sign-in mode'] : [];
  for (const source of mapping.sources) {
    lines.push(`source ${source.id}`);
    for (const role of RULE_ROLES) {
      const hidden = rulesOfSource(file, source.id)?.[role];
      let status = '';
      if (recorded !== undefined) {
        const same = isDeepStrictEqual(rulesOfSource(recorded, source.id)?.[role], hidden);
        allRecorded &&= same;
        status = same ? ' (as recorded)' : ' (not as recorded)';
      }
      if (hidden === undefined) lines.push(`  ${role}${status}: nothing hidden`);
      else lines.push(`  ${role}${status}:`, ...hiddenLines(hidden, mapping.typeRules?.[source.id]?.[role]?.entities ?? []));
    }
  }
  if (recorded !== undefined) lines.push(allRecorded ? 'the file is what is recorded' : 'the file is not what is recorded: record it with neburyx type-rules record, then restart every process with this file');
  return `${lines.join('\n')}\n`;
}

/** `named` are the entity types the file names; any other hidden one is hidden because it shares a label with one of them. */
function hiddenLines(hidden: EffectiveRule, named: readonly string[]): readonly string[] {
  const listed = (names: readonly string[]): string => (names.length === 0 ? 'none' : names.join(', '));
  return [
    `    entity types: ${listed(hidden.entities.map((type) => (named.includes(type) ? type : `${type} (shared label)`)))}`,
    `    labels: ${listed(hidden.labels)}`,
    `    relationship types: ${listed(hidden.relationships)}`,
  ];
}
