import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assembleGate } from '../../../services/api/src/gate/assemble.js';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import type { SourceGateOptions } from '../../../services/api/src/gate/source-gate.js';
import { CAPABILITIES_ID } from '../../../services/api/src/gate/templates/capabilities.js';
import { DEGREE_PROBE_ID } from '../../../services/api/src/gate/templates/degree-probe.js';
import { PRIVILEGES_ID } from '../../../services/api/src/gate/templates/privileges.js';
import { SCHEMA_INDEXES_ID } from '../../../services/api/src/gate/templates/schema-indexes.js';
import { SCHEMA_TOKENS_ID } from '../../../services/api/src/gate/templates/schema-tokens.js';
import { STABLE_ID_DUPLICATES_ID } from '../../../services/api/src/gate/templates/stable-id-duplicates.js';
import { communitySeams } from '../../../services/api/src/seams/community-seams.js';
import { runTestSourceCommand } from '../../../services/api/src/source-test/command.js';
import { fakeProbeDriver } from '../../../services/api/src/testing/fake-probe-driver.js';
import { sourceWith } from '../../../services/api/src/testing/gate-fixtures.js';
import type { Installation } from '../../../services/api/src/testing/installation.js';
import { MARKED_CONNECTION, SOURCE_LOGIN, SOURCE_PASSWORD } from './marked-installations.js';
import { fittingIndexes } from '../../../services/api/src/testing/fitting-schema.js';
import { fileOf } from '../../../services/api/src/testing/mapping.js';
import { fittingSchemaAnswer, serverExecutor, SERVER_ROW } from '../../../services/api/src/testing/source-tester.js';

const SCHEMA_READS: ReadonlySet<string> = new Set([SCHEMA_TOKENS_ID, SCHEMA_INDEXES_ID, STABLE_ID_DUPLICATES_ID, DEGREE_PROBE_ID]);

/** Whether a constraint holds the source's IDs unique; where none does, a test of the source also looks for duplicates. */
export type StableIds = 'constrained' | 'unconstrained';

/** A schema that fits the mapping, as `ids` says its IDs are held. */
const schemaAnswer = (ids: StableIds) => (call: ExecuteCall): ExecuteOutcome => {
  if (call.templateId !== SCHEMA_INDEXES_ID || ids === 'constrained') return fittingSchemaAnswer(call);
  const fitting = fittingIndexes(call.parameters);
  return { status: 'rows', rows: [{ ...fitting, indexes: fitting.indexes.map((index) => ({ ...index, constrained: false })) }] };
};

/** The reads of a test of a source, answered as a server whose schema fits the mapping answers them; the privileges read is refused, as Community refuses it. */
export function serverAnswers(ids: StableIds): (call: ExecuteCall) => ExecuteOutcome | undefined {
  const schema = schemaAnswer(ids);
  return (call) => {
    if (call.templateId === CAPABILITIES_ID) return { status: 'rows', rows: [SERVER_ROW] };
    if (call.templateId === PRIVILEGES_ID) return { status: 'unavailable', reason: 'refused' };
    return SCHEMA_READS.has(call.templateId) ? schema(call) : undefined;
  };
}

/** `test-source` on the installation's database, over a source whose reads and write probe are fakes; its mapping file is written into `folder`. */
export function sourceTestCommand(app: Installation, folder: string, ids: StableIds = 'constrained') {
  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileOf(sourceWith('demo', { ...MARKED_CONNECTION, auth: { kind: 'basic', username_env: 'SOURCE_USER', password_env: 'SOURCE_PASSWORD' } })));
  const env = { DATABASE_URL: app.database.appUrl, NEBURYX_CONFIG: file, SOURCE_USER: SOURCE_LOGIN, SOURCE_PASSWORD };
  const probe = fakeProbeDriver();
  const run = (...args: readonly string[]) =>
    runTestSourceCommand(['--name', 'demo', ...args], env, {
      stdout: { write: () => true },
      stderr: { write: () => true },
      openProbeDriver: probe.factory,
      openSourceGate: (options: SourceGateOptions) => {
        const defaults = communitySeams();
        const parts = assembleGate({ mapping: options.mapping, seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: options.seams.readAudit ?? defaults.audit }, executor: serverExecutor(undefined, undefined, schemaAnswer(ids)), logger: options.logger });
        return { ...parts, close: () => Promise.resolve() };
      },
    });
  return { run, probe };
}
