import { randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, statSync, watch } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAgentSettings } from '@neburyx/contracts';
import type { AuditSinkContext, ConfigureSourceBudgets, MountedStores, RunRecordRemoval, PolicyProvider, PrincipalResolver, ProfileExtension, RecordJob, RequestGuard } from '@neburyx/contracts';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import type { AuditQueue } from './audit/queue.js';
import { combinedCounts, stopQueues, wireAudit } from './audit/wiring.js';
import { createAuditStore, StoreProbeError, type AuditStore } from './audit/store-sink.js';
import { createEventQueue, type EventQueue } from './audit/queue.js';
import { PATTERN_AUDIT_ACTIONS, type PatternEvent } from './patterns/pattern-events.js';
import { AUDIT_STOP_LIMIT_MS, auditSettingsOf } from './audit/settings.js';
import { ConfigError, parseConfig } from './config.js';
import { deriveAuditPayloadKey, deriveSigningKey } from './ask/signing-key.js';
import { createCursorCodec } from './gate/cursor/codec.js';
import { isInContainer, warnIfExposed } from './exposure.js';
import { IdentityModeMismatchError, IdentityStartError } from './identity/errors.js';
import { identityModeOf, LINKS_WITHOUT_MODE_MESSAGE, SIGN_IN_NOT_IN_BUILD_MESSAGE, signInSettingsOf } from './identity/mode.js';
import { identityServerOf, LOOPBACK_PUBLISH_MESSAGE } from './identity/start-settings.js';
import type { ServerSettings } from './identity/server-settings.js';
import { MappingError } from './mapping/diagnostics.js';
import { loadMappingFile } from './mapping/load.js';
import { createDevReloader, type DevReloader } from './mapping/dev-reload.js';
import { createLiveMapping } from './mapping/live.js';
import { typeRestrictionsIn } from './mapping/type-rules.js';
import { createUnrecordedNote, NotServedError, servedBesideRecord } from './type-rules/against-record.js';
import { guardedStoreOf } from './type-rules/guarded-store.js';
import { declaredTypesIn } from './identity/source-decision.js';
import { retentionOf } from './mapping/retention.js';
import { createSwitchableGate } from './gate/switchable-gate.js';
import { createSchemaReadTally } from './gate/schema-read-tally.js';
import { causeOf, EXTENSION_CONFIGURE_FAILED_MESSAGE, EXTENSION_LOGGER_FAILED_MESSAGE, IDENTITY_CONFIGURE_FAILED_MESSAGE, IDENTITY_NO_CHECK_MESSAGE, IDENTITY_NO_PERSON_MESSAGE, IDENTITY_NO_POLICY_MESSAGE, identityCauseOf, loadIdentityExtension, loadProfileExtension, startRunRecordRemoval, registeredExtensionLoader, TYPE_RULES_NOT_ENFORCED_MESSAGE, type ExtensionLoader, IDENTITY_NO_SECOND_LOOK_MESSAGE } from './profile/extension.js';
import { composeProfileExtensions } from './profile/compose.js';
import { decidePreviewSwitch, previewInputsOf } from './profile/switch.js';
import type { MappingModel } from './mapping/model.js';
import { createAppStore, STORE_QUERY_TIMEOUT_MS, STORE_STATEMENT_TIMEOUT_MS, type AppStore } from './app-store.js';
import { createAddressCache, lookupStream } from './db/lookup.js';
import { POOL_SIZE } from './db/pool.js';
import { uuidv7 } from './identity/uuid.js';
import { AGENT_NOT_IN_BUILD_MESSAGE, EVIDENCE_NOT_IN_BUILD_MESSAGE, evidenceSettingsPresent, extensionWanted, providerFeaturesWanted, readAiEnablement } from './profile/ai-enablement.js';
import { readAiSlotShare } from './seams/ai-share.js';
import { communitySeams } from './seams/community-seams.js';
import { privilegedAuditOf } from './seams/seams.js';
import { fileQueryDepsOf } from './gate/file-query.js';
import { createSourceGate, type SourceGate, type SourceGateOptions } from './gate/source-gate.js';
import { createSavedLimitsReader } from './mapping/limits-in-force.js';
import { SourceGateError } from './gate/allowlist.js';
import { createReachabilityCache, seedFromStartup } from './source-ping/cache.js';
import { createPingOutcomeLog } from './source-ping/outcome-log.js';
import { createScheduledPing } from './source-ping/ping.js';
import { applyPingResults } from './source-ping/state.js';
import { createFirstContact, type FirstContact } from './source-test/first-contact.js';
import { deriveReferenceKeys } from './reference/keys.js';
import { observingStoreOf } from './source-test/observing-store.js';
import { createUsabilityRecord } from './source-test/usability.js';
import { refreshUsability } from './source-test/usability-refresh.js';
import { PING_INTERVAL_MS, startPingSchedule, type PingSchedule } from './source-ping/schedule.js';
import { createStartupChecker, startupProblem, type StartupResult } from './source-test/startup.js';
import { createSourceTester } from './source-test/tester.js';
import { startJobRunner, type JobRunner } from './jobs/runner.js';
import { exportDirectoryProblem } from './exports/directory.js';
import { watchlistsFolderProblem } from './watchlists/folder.js';
import { loadWatchlists } from './watchlists/load.js';
import { WatchlistError } from './watchlists/error.js';
import { watchlistLogFields } from './watchlists/log-fields.js';
import { EMPTY_WATCHLISTS, type WatchlistRegistry } from './watchlists/registry.js';
import { LookupConfigError } from './lookup/error.js';
import { loadLookupConfig } from './lookup/load.js';
import { lookupLogFields, privateAddressIds } from './lookup/log-fields.js';
import { EMPTY_LOOKUP, type LookupRegistry } from './lookup/registry.js';
import type { LookupTransport } from './lookup/transport.js';
import { createExportFileStore } from './exports/store.js';
import { maintenanceTasks } from './jobs/maintenance.js';
import { warnOfKeptChats } from './jobs/thread-removal.js';
import { createRetentionRead } from './settings/retention.js';
import { TaskConfigError, validateTasks, type Task } from './jobs/tasks.js';
import { typeDescriptionsOf } from './registry/profile.js';
import { hiddenTypesByAiRole } from './registry/route-catalogs.js';

const SHIPPED_MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

export interface StartIo {
  readonly stderr: { write(text: string): unknown };
  readonly logger: FastifyBaseLogger;
  readonly defaultWebRoot: string;
  /** Where export files go when `NEBURYX_EXPORT_DIR` is not set; the shipped default unless a test names its own. */
  readonly defaultExportDirectory?: string;
  readonly portOverride?: number;
  readonly pingIntervalMs?: number;
  readonly startupProblem?: (results: readonly StartupResult[]) => string | undefined;
  readonly openSourceGate?: (options: SourceGateOptions) => SourceGate;
  /** What sends an approved outside lookup; the shipped transport unless a test names its own. */
  readonly lookupTransport?: LookupTransport;
  /** Makes the built-in audit store, the writer of the events of reads and of privileged actions; the shipped one unless a test names its own. */
  readonly openAuditStore?: (context: AuditSinkContext) => AuditStore;
  readonly openStore?: (url: string, onConnectionError: () => void, migrationsDirectory: string, previewMigrationsDirectory?: string) => AppStore;
  readonly migrationsDirectory?: string;
  readonly tasks?: readonly Task[];
  /** Starts the job runner; the shipped one unless a test says otherwise. */
  readonly startJobRunner?: typeof startJobRunner;
  readonly fileExists?: (path: string) => boolean;
  /** The loader of the enterprise extension; the registered one unless a test names its own. */
  readonly extensionLoader?: ExtensionLoader;
  /** What watches the folder of the mapping file in dev mode, and how long it waits after the last change; the shipped ones unless a test names its own. */
  readonly watch?: typeof watch;
  readonly devReloadDebounceMs?: number;
}

class StartupStop extends Error {}

/** `closeAdmission` makes the writer of the events of reads refuse every new write: the signal handler calls it when the grace period of a stop is over, so nothing new starts while the process ends. */
export type StartResult = { readonly exitCode: 0; readonly app: FastifyInstance; readonly closeAdmission?: () => void } | { readonly exitCode: 1 };

function hasReadableIndex(webRoot: string): boolean {
  try {
    const index = join(webRoot, 'index.html');
    accessSync(index, constants.R_OK);
    return statSync(index).isFile();
  } catch {
    return false;
  }
}

type FailureCategory = 'database-connection' | 'timeout' | 'unknown';

const CONNECTION_FAILURE = /connection terminated|connection (refused|reset)|server closed the connection|timeout exceeded when trying to connect|database system is (starting up|shutting down)|too many clients/i;
const TIMEOUT_FAILURE = /time(d)? ?out|aborted/i;
/** The classes a start-up error may be named by; any other class is called `other`, since a class name is the code's to choose and could hold anything. */
const KNOWN_CLASSES: ReadonlySet<string> = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'AggregateError', 'TimeoutError', 'AbortError', 'DatabaseError']);
/** The only codes that are shown: system error numbers of a lost or refused connection and database states of a connection, a login or a missing database; any other code is called unrecognized, since a code is the error's own text. */
const SHOWN_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNABORTED', 'EHOSTUNREACH', 'ENETUNREACH', '57P03', '53300', '08000', '08001', '08003', '08004', '08006', '28000', '28P01', '3D000', '42501']);
const MAX_PROTOTYPES = 10;

/** The names of the classes of an error, nearest first, read from property descriptors so that no accessor of the error runs; a proxy's trap may still throw, which the caller catches. */
function classNamesOf(error: object): string[] {
  const names: string[] = [];
  let prototype: object | null = error;
  for (let depth = 0; depth < MAX_PROTOTYPES; depth += 1) {
    prototype = Object.getPrototypeOf(prototype);
    if (prototype === null) break;
    const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
    const name: unknown = typeof constructor === 'function' ? Object.getOwnPropertyDescriptor(constructor, 'name')?.value : undefined;
    if (typeof name === 'string') names.push(name);
  }
  return names;
}

/** What kind of failure an error without a code is, from its classes and its message; the message is read to choose and never shown, since a connection string or a value can be in it. */
function categoryOf(names: readonly string[], message: string): FailureCategory {
  if (names.includes('TimeoutError') || names.includes('AbortError')) return 'timeout';
  if (CONNECTION_FAILURE.test(message)) return 'database-connection';
  return TIMEOUT_FAILURE.test(message) ? 'timeout' : 'unknown';
}

function descriptorValue(error: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(error, key)?.value;
}

function describeStartFailureOf(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? descriptorValue(error, 'code') : undefined;
  switch (code) {
    case 'EADDRINUSE':
      return 'NEBURYX_PORT is already in use';
    case 'EACCES':
      return 'NEBURYX_PORT needs more privileges than this process has';
    case '42P01':
    case '42703':
      return 'the database schema is behind this version; run neburyx migrate';
    case 'EADDRNOTAVAIL':
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'NEBURYX_HOST is not an address of this machine';
    default:
      if (typeof code === 'string') return SHOWN_CODES.has(code) ? `start-up failed (${code})` : 'start-up failed (unrecognized code)';
      if (typeof error !== 'object' || error === null) return 'start-up failed (unknown)';
      {
        const names = classNamesOf(error);
        const message = descriptorValue(error, 'message');
        const label = names.find((name) => KNOWN_CLASSES.has(name)) ?? 'other';
        return `start-up failed (${label}, ${categoryOf(names, typeof message === 'string' ? message : '')})`;
      }
  }
}

/** The words for a start-up failure. Looking at an error must never throw or print a value of it, so the words come only from fixed labels, and a failure to look is the plain words. */
export function describeStartFailure(error: unknown): string {
  try {
    return describeStartFailureOf(error);
  } catch {
    return 'start-up failed';
  }
}

/** The budgets of each source that an extension's files are checked against at start-up. */
export function configureBudgets(sources: readonly { readonly id: string; readonly budgets: { readonly maxHops: number; readonly pathResultsCap: number; readonly maxPage: number } }[]): Record<string, ConfigureSourceBudgets> {
  return Object.fromEntries(sources.map((source) => [source.id, { maxHops: source.budgets.maxHops, pathResultsCap: source.budgets.pathResultsCap, maxPage: source.budgets.maxPage }]));
}

export async function start(env: Readonly<Record<string, string | undefined>>, io: StartIo): Promise<StartResult> {
  let config;
  try {
    config = parseConfig(env, { webRoot: io.defaultWebRoot, ...(io.defaultExportDirectory === undefined ? {} : { exportDirectory: io.defaultExportDirectory }) });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    io.stderr.write(`${error.message}\n`);
    if (error.keys.includes('NEBURYX_DEV')) io.stderr.write('NEBURYX_DEV is 1 to read the mapping file again when it is saved, and unset otherwise\n');
    return { exitCode: 1 };
  }

  if (!hasReadableIndex(config.webRoot)) {
    io.stderr.write('invalid configuration: NEBURYX_WEB_ROOT has no readable index.html\n');
    return { exitCode: 1 };
  }

  const exportProblem = exportDirectoryProblem(config.exportDirectory);
  if (exportProblem !== undefined) {
    io.stderr.write(`invalid configuration: NEBURYX_EXPORT_DIR ${exportProblem}\n`);
    return { exitCode: 1 };
  }

  let watchlists: WatchlistRegistry = EMPTY_WATCHLISTS;
  if (config.watchlistsFolder !== undefined) {
    const watchlistsProblem = watchlistsFolderProblem(config.watchlistsFolder);
    if (watchlistsProblem !== undefined) {
      io.stderr.write(`invalid configuration: NEBURYX_WATCHLISTS_FOLDER ${watchlistsProblem}\n`);
      return { exitCode: 1 };
    }
    try {
      const loaded = loadWatchlists(config.watchlistsFolder);
      watchlists = loaded.registry;
      io.logger.info({ event: 'watchlists.loaded', ...watchlistLogFields(watchlists, loaded.ignoredFiles) }, 'watchlists loaded');
    } catch (error) {
      if (!(error instanceof WatchlistError)) throw error;
      io.stderr.write(`${error.message}\n`);
      return { exitCode: 1 };
    }
  }

  let mapping: MappingModel = { sources: [] };
  if (config.mappingPath !== undefined) {
    try {
      mapping = loadMappingFile(config.mappingPath);
    } catch (error) {
      if (!(error instanceof MappingError)) throw error;
      io.stderr.write(`${error.message}\n`);
      return { exitCode: 1 };
    }
  }

  // before anything is written: the first start fixes the mode, and a build that cannot serve it must not
  const loader = io.extensionLoader ?? registeredExtensionLoader();
  const identityMode = identityModeOf(mapping);
  const loadIdentity = loader?.loadIdentity;
  if (identityMode !== 'none' && loadIdentity === undefined) {
    io.stderr.write(`${SIGN_IN_NOT_IN_BUILD_MESSAGE}\n`);
    return { exitCode: 1 };
  }
  if (identityMode === 'none' && mapping.links !== undefined) {
    io.stderr.write(`${LINKS_WITHOUT_MODE_MESSAGE}\n`);
    return { exitCode: 1 };
  }

  let lookup: LookupRegistry = EMPTY_LOOKUP;
  if (config.lookupConfig !== undefined) {
    try {
      lookup = loadLookupConfig(config.lookupConfig, mapping);
    } catch (error) {
      if (!(error instanceof LookupConfigError)) throw error;
      io.stderr.write(`${error.message}\n`);
      return { exitCode: 1 };
    }
    io.logger.info({ event: 'lookup.configured', ...lookupLogFields(lookup) }, 'outside lookup destinations configured');
    for (const id of privateAddressIds(lookup)) io.logger.warn({ event: 'lookup.private-address-allowed', destination: id }, 'private addresses are allowed for a lookup destination');
  }

  let decision;
  try {
    decision = decidePreviewSwitch(previewInputsOf(env, mapping));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    io.stderr.write(`${error.message}\n`);
    return { exitCode: 1 };
  }
  if (decision.state === 'refused') {
    io.stderr.write(`${decision.message}\n`);
    return { exitCode: 1 };
  }

  // the agent's settings are checked whatever its switch says and whether or not the extension is loaded
  const agentSettings = checkAgentSettings(env);
  if (!agentSettings.ok) {
    for (const problem of agentSettings.problems) io.stderr.write(`invalid configuration: ${problem}\n`);
    return { exitCode: 1 };
  }
  const enabling = readAiEnablement(env);
  if (!enabling.ok) {
    for (const problem of enabling.problems) io.stderr.write(`invalid configuration: ${problem}\n`);
    return { exitCode: 1 };
  }
  const { enablement } = enabling;
  if (decision.state !== 'on' && extensionWanted(enablement, false) && loader === undefined) {
    io.stderr.write('invalid configuration: an AI provider key is set but this build has no AI code\n');
    return { exitCode: 1 };
  }
  const evidenceWanted = evidenceSettingsPresent(env);
  if (evidenceWanted && loader === undefined) {
    io.stderr.write(`${EVIDENCE_NOT_IN_BUILD_MESSAGE}\n`);
    return { exitCode: 1 };
  }
  if (agentSettings.agent === 'on' && loader === undefined) {
    io.stderr.write(`${AGENT_NOT_IN_BUILD_MESSAGE}\n`);
    return { exitCode: 1 };
  }
  const agentWanted = agentSettings.agent !== 'off' && loader !== undefined;
  const providerOff = !providerFeaturesWanted(enablement, decision.state === 'on');
  const agentOnly = agentWanted && providerOff;
  let extension: ProfileExtension | undefined;
  let aiShare: number | undefined;
  if (extensionWanted(enablement, decision.state === 'on', agentWanted, evidenceWanted)) {
    const loaded = await loadProfileExtension(loader);
    if (!loaded.ok) {
      if (loaded.cause !== undefined) io.logger.error({ event: 'profile.extension_load_failed', cause: loaded.cause }, 'enterprise extension could not be loaded');
      io.stderr.write(`${loaded.message}\n`);
      return { exitCode: 1 };
    }
    extension = loaded.extension;
    io.logger.info({ event: 'profile.extension_loaded', extension: extension.name }, 'enterprise extension loaded');
    try {
      extension.attachLogger?.(io.logger);
    } catch (error) {
      io.logger.error({ event: 'profile.extension_logger_failed', cause: causeOf(error) }, 'enterprise extension could not take the logger');
      io.stderr.write(`${EXTENSION_LOGGER_FAILED_MESSAGE}\n`);
      return { exitCode: 1 };
    }
    if (extension.configure !== undefined) {
      const { evidencePacksDays } = retentionOf(mapping);
      let outcome;
      try {
        outcome = await extension.configure(mapping.ai ?? {}, env, { sourceIds: mapping.sources.map((source) => source.id), budgets: configureBudgets(mapping.sources), ...(evidencePacksDays === undefined ? {} : { retention: { evidencePacksDays } }), typeDescriptions: Object.fromEntries(mapping.sources.map((source) => [source.id, typeDescriptionsOf(source)])), ...(mapping.typeRules === undefined ? {} : { hiddenTypesByRole: hiddenTypesByAiRole(mapping) }), ...(providerOff && !agentWanted ? { evidenceOnly: true } : {}), features: providerOff ? { ask: false, summary: false, assistant: false } : { ask: enablement.ask, summary: enablement.summary, assistant: enablement.providerConfigured && enablement.assistant }, ...(agentWanted ? { agent: { wanted: true, explicit: agentSettings.agent === 'on', only: agentOnly } } : {}) });
      } catch (error) {
        io.logger.error({ event: 'profile.extension_configure_failed', cause: causeOf(error) }, 'enterprise extension could not be configured');
        io.stderr.write(`${EXTENSION_CONFIGURE_FAILED_MESSAGE}\n`);
        return { exitCode: 1 };
      }
      if (!outcome.ok) {
        for (const problem of outcome.problems) io.stderr.write(`invalid configuration: ${problem}\n`);
        return { exitCode: 1 };
      }
      for (const warning of outcome.warnings ?? []) io.logger.warn({ event: warning.event }, warning.message);
    }
    const share = readAiSlotShare(env);
    if (!share.ok) {
      io.stderr.write(`invalid configuration: ${share.problem}\n`);
      return { exitCode: 1 };
    }
    aiShare = share.share;
  }

  // in dev mode the mapping can be replaced by a reload, so what reads it takes it from a live mapping; otherwise it is the model loaded above
  const live = config.dev ? createLiveMapping(mapping) : undefined;
  const served: MappingModel = live ?? mapping;
  // the sign-in code is loaded for a mode alone, whatever the AI and evidence settings, and says who a person is before anything is written
  let identity: ProfileExtension | undefined;
  let principals: PrincipalResolver | undefined;
  let server: ServerSettings | undefined;
  let guard: RequestGuard | undefined;
  let policy: PolicyProvider | undefined;
  if (identityMode !== 'none' && loadIdentity !== undefined) {
    const inContainer = isInContainer(env, io.fileExists ?? existsSync);
    const read = identityServerOf(mapping.server, { host: config.host, inContainer });
    if (!read.ok) {
      for (const problem of read.problems) io.stderr.write(`invalid configuration: ${problem}\n`);
      return { exitCode: 1 };
    }
    server = read.settings;
    if (read.cleartextInContainer) io.logger.warn({ event: 'identity.cleartext_in_container' }, LOOPBACK_PUBLISH_MESSAGE);
    const loaded = await loadIdentityExtension({ loadIdentity });
    if (!loaded.ok) {
      if (loaded.cause !== undefined) io.logger.error({ event: 'identity.load_failed', cause: loaded.cause }, 'sign-in code could not be loaded');
      io.stderr.write(`${loaded.message}\n`);
      return { exitCode: 1 };
    }
    identity = loaded.extension;
    try {
      identity.attachLogger?.(io.logger);
      const settings = signInSettingsOf(mapping);
      const signIn = settings === undefined ? undefined : { ...settings, publicOrigin: read.origin, ...(mapping.auth?.organization === undefined ? {} : { organization: mapping.auth.organization }), ...(mapping.auth?.session === undefined ? {} : { session: mapping.auth.session }), ...(mapping.auth?.lockout === undefined ? {} : { lockout: mapping.auth.lockout }), ...(mapping.auth?.sign_in_limits === undefined ? {} : { limits: mapping.auth.sign_in_limits }), ...(mapping.auth?.totp_key_env === undefined ? {} : { totpKeyEnv: mapping.auth.totp_key_env }), ...(mapping.auth?.break_glass?.allowed_cidrs === undefined ? {} : { breakGlass: { allowedCidrs: mapping.auth.break_glass.allowed_cidrs } }), ...(mapping.links === undefined ? {} : { links: mapping.links }) };
      const outcome = await identity.configure?.({}, env, { sourceIds: mapping.sources.map((source) => source.id), ...(signIn === undefined ? {} : { signIn }) });
      if (outcome !== undefined && !outcome.ok) {
        for (const problem of outcome.problems) io.stderr.write(`invalid configuration: ${problem}\n`);
        return { exitCode: 1 };
      }
      for (const warning of outcome?.warnings ?? []) io.logger.warn({ event: warning.event }, warning.message);
      principals = identity.principalResolver?.();
      guard = identity.requestGuard?.();
      policy = identity.policyProvider?.({ typeRestrictionsOf: typeRestrictionsIn(served) });
    } catch (error) {
      io.logger.error({ event: 'identity.configure_failed', cause: identityCauseOf(error) }, 'sign-in code could not be configured');
      io.stderr.write(`${IDENTITY_CONFIGURE_FAILED_MESSAGE}\n`);
      return { exitCode: 1 };
    }
    if (principals === undefined) {
      io.stderr.write(`${IDENTITY_NO_PERSON_MESSAGE}\n`);
      return { exitCode: 1 };
    }
    // without these a person signed out or changed while their request runs would never be seen
    if (principals.current === undefined || principals.again === undefined) {
      io.stderr.write(`${IDENTITY_NO_SECOND_LOOK_MESSAGE}\n`);
      return { exitCode: 1 };
    }
    if (guard === undefined) {
      io.stderr.write(`${IDENTITY_NO_CHECK_MESSAGE}\n`);
      return { exitCode: 1 };
    }
    if (policy === undefined) {
      io.stderr.write(`${IDENTITY_NO_POLICY_MESSAGE}\n`);
      return { exitCode: 1 };
    }
  }
  // a rule nothing enforces must not be taken as one that is in force
  if (mapping.typeRules !== undefined && policy?.enforcesTypeRules !== true) {
    io.stderr.write(`${TYPE_RULES_NOT_ENFORCED_MESSAGE}\n`);
    return { exitCode: 1 };
  }
  // what runs beside the application: both kinds of code. What the application serves as AI and evidence stays `extension`.
  const mounted = identity === undefined ? extension : composeProfileExtensions([identity, ...(extension === undefined ? [] : [extension])]);

  try {
    if (io.tasks !== undefined) validateTasks(io.tasks);
  } catch (error) {
    if (!(error instanceof TaskConfigError)) throw error;
    io.stderr.write(`${error.message}\n`);
    return { exitCode: 1 };
  }

  let store: AppStore | undefined;
  let jobs: JobRunner | undefined;
  let sourceGate: SourceGate | undefined;
  let app: FastifyInstance | undefined;
  let pingSchedule: PingSchedule | undefined;
  let firstContact: FirstContact | undefined;
  let openedStores: MountedStores | undefined;
  let runRecords: RunRecordRemoval | undefined;
  let auditStore: AuditStore | undefined;
  let auditQueue: AuditQueue | undefined;
  let copyQueue: AuditQueue | undefined;
  let historyQueue: EventQueue<PatternEvent> | undefined;
  let recordQueue: EventQueue<RecordJob> | undefined;
  let devReloader: DevReloader | undefined;
  try {
    const addresses = createAddressCache();
    const openStore = io.openStore ?? ((url, report, directory, preview) => createAppStore(url, report, { migrationsDirectory: directory, connectionTimeoutMs: config.connectTimeoutMs, readinessLimitMs: config.readinessLimitMs, addresses, ...(preview === undefined ? {} : { previewMigrationsDirectory: preview, onMigrationsPending: () => io.logger.warn({ event: 'migrations.extension_pending' }, 'the migrations of the AI extension are not applied to this database; run neburyx migrate with the same environment') }) }));
    store = openStore(
      config.databaseUrl,
      () => io.logger.warn({ event: 'database.connection_error' }, 'database connection error'),
      io.migrationsDirectory ?? SHIPPED_MIGRATIONS,
      mounted?.migrationsDirectory,
    );
    // the checks that count for this process are the ones stored from here on
    const startedAt = new Date().toISOString();
    // compared first, so that a start that is refused makes no write, and again inside each write of the start, so that rules recorded meanwhile are not written over
    const recordedAsTheFile = servedBesideRecord(mapping);
    recordedAsTheFile(await store.recordedTypeRules(recordedAsTheFile.sourceIds));
    await store.initialize(identityMode, recordedAsTheFile);
    const openedStore = store;
    const exportFiles = createExportFileStore(config.exportDirectory);
    const usability = createUsabilityRecord();
    // where someone signs in, a source's checks and state are written only while its recorded rules are those of this process
    const writingStore = identity === undefined ? openedStore : guardedStoreOf(openedStore, served);
    const observingStore = observingStoreOf(writingStore, usability);
    for (const sourceId of await store.syncSources(mapping.sources, recordedAsTheFile)) {
      io.logger.warn({ event: 'source.identity_changed', sourceId }, 'source now points to a different database');
    }
    // a key that is not configured is made for this process only, so a page opened before a restart, or on another copy, says "Start again"
    if (config.cursorKey === undefined) io.logger.warn({ event: 'cursor.key_not_set' }, 'NEBURYX_CURSOR_KEY is not set: page cursors and Ask Continue tokens do not survive a restart and are not valid across API copies');
    const cursorKeyMaterial = config.cursorKey ?? randomBytes(32);
    const cursors = createCursorCodec({ key: cursorKeyMaterial, clock: Date.now });
    const referenceKeys = deriveReferenceKeys(await store.referenceKey());
    // a rule needs a sign-in, whose mode is fixed at the first start: without one the record is never asked
    const readRecordedRules = identity === undefined ? undefined : (sourceIds: readonly string[]) => openedStore.recordOfSources(sourceIds);
    const noteUnrecorded = createUnrecordedNote(io.logger);
    const declaredTypesFor = (sources: MappingModel) => declaredTypesIn(sources, referenceKeys.ruleVersion, readRecordedRules, noteUnrecorded);
    const servedTypes = declaredTypesFor(served);
    // one set of seams for the process: the gate's read slots are the app's
    const community = communitySeams(aiShare === undefined ? {} : { aiShare });
    // the audit store writes with the application's own login and the limits of the application's pool
    const auditContext: AuditSinkContext = {
      databaseUrl: config.databaseUrl,
      poolSize: POOL_SIZE,
      connectionTimeoutMs: config.connectTimeoutMs,
      connectionStream: lookupStream(addresses),
      // the store ends a write at the limit the queue gives it, so the write is over when the queue stops waiting for it
      statementTimeoutMs: Math.min(STORE_STATEMENT_TIMEOUT_MS, config.auditWriteTimeoutMs),
      queryTimeoutMs: Math.min(STORE_QUERY_TIMEOUT_MS, config.auditWriteTimeoutMs),
      newId: uuidv7,
      onConnectionError: () => io.logger.warn({ event: 'database.connection_error' }, 'database connection error'),
      auditWriteTimeoutMs: config.auditWriteTimeoutMs,
      onWriteRefused: (fields) => io.logger.warn({ event: 'audit.write_refused', ...fields }, 'an audit event that must be stored was refused'),
      batchWaitMs: config.auditBatchWaitMs,
      batchMaxRows: config.auditBatchRows,
    };
    auditStore = (io.openAuditStore ?? createAuditStore)(auditContext);
    // a read is refused when its event cannot be stored, so a process that cannot store one does not start
    try {
      await auditStore.probe();
    } catch (error) {
      throw new StartupStop(`the audit store cannot take a write${error instanceof StoreProbeError ? ` (${error.cause_})` : ''}: the database must hold the audit_events table and the audit_append function (run neburyx migrate) and the application login must be allowed to run it`);
    }
    // the extension's own stores are made with the same login; it builds no audit sink, and its events go through the queue and the durable writer below
    openedStores = mounted?.openStores?.(auditContext);
    await openedStores?.ready?.();
    const storeProblems = (await openedStores?.startProblems?.()) ?? [];
    if (storeProblems.length > 0) throw new StartupStop(storeProblems.map((problem) => `invalid configuration: ${problem}`).join('\n'));
    const audit = wireAudit({ sinkNames: config.auditSinks, store: auditStore, settings: auditSettingsOf(config), logger: io.logger });
    auditQueue = audit.queue;
    mounted?.attachAudit?.(audit.audit);
    mounted?.attachDurableAudit?.(audit.readAudit);
    // the history of the patterns is written in every edition, through a queue of its own
    historyQueue = createEventQueue<PatternEvent>({
      sinks: [{ name: 'pattern-history', sink: { record: (event) => openedStore.insertPatternEvent(event, config.auditWriteTimeoutMs) } }],
      idFields: (event) => ({ action: PATTERN_AUDIT_ACTIONS[event.action], actorId: event.actorId, sourceId: event.sourceId }),
      settings: auditSettingsOf(config),
      logger: io.logger,
    });
    // the stored run records of the extension are written through a queue of their own
    const records = createEventQueue<RecordJob>({
      sinks: [{ name: 'run-records', sink: { record: (job, options) => job.write(options?.signal) } }],
      idFields: (job) => job.ids,
      settings: auditSettingsOf(config),
      logger: io.logger,
    });
    recordQueue = records;
    mounted?.attachRecordQueue?.({ enqueue: (job) => void records.sink.record(job) });
    const queues = [...[auditQueue, audit.copyQueue, historyQueue, recordQueue].flatMap((queue) => (queue === undefined ? [] : [queue.counts])), auditStore.counts];
    // the one resolver taken above, so no later member of an extension can stand in for it
    const seams = { ...community, audit: audit.audit, readAudit: audit.readAudit, privilegedAudit: audit.privilegedAudit, ...(principals === undefined ? {} : { principals }), ...(policy === undefined ? {} : { policy }) };
    copyQueue = audit.copyQueue;
    const schemaReadTally = createSchemaReadTally();
    const savedLimits = createSavedLimitsReader(identity?.sourceLimits, (traceId) => io.logger.warn({ event: 'gate.saved_limits_unavailable', traceId }, 'saved source limits are unavailable'));
    sourceGate = (io.openSourceGate ?? createSourceGate)({ mapping, env, seams, savedLimits, declaredTypesOf: declaredTypesFor(mapping), logger: io.logger, cursors, referenceKeys, schemaReadTally, ...(extension?.askFolder === undefined ? {} : { fileQueries: fileQueryDepsOf(() => extension?.askFolder?.()) }) });
    const initialGate = sourceGate;
    // in dev mode the gate can be replaced by a reload as the mapping can, so what the app, the checks and the ping hold is a switchable gate; otherwise it is the gate made here
    const switchable = config.dev ? createSwitchableGate(initialGate) : undefined;
    const gate = switchable ?? initialGate;
    const results = await createStartupChecker({ system: gate.system, mapping, store: observingStore, logger: io.logger }).run();
    // a read of a source is refused when its event cannot be stored, so a start that cannot store the events of its own checks does not go on
    if (results.some((result) => result.auditUnavailable === true)) throw new StartupStop('the events of the start-up checks of the sources could not be stored in the audit store, so the start stops; check the database and start again');
    const reachability = createReachabilityCache(mapping.sources.map((source) => source.id));
    seedFromStartup(reachability, results);
    const problem = (io.startupProblem ?? startupProblem)(results);
    if (problem !== undefined) throw new StartupStop(problem);
    const pinnedRetention = config.auditRetentionPinned ? config.auditRetentionDays : undefined;
    const auditRetention = createRetentionRead({ pinned: pinnedRetention, store: openedStore, logger: io.logger });
    const tasks = io.tasks ?? [...maintenanceTasks({ store: openedStore, exports: openedStore, files: exportFiles, audit: privilegedAuditOf(seams), logger: io.logger, retention: auditRetention, newId: uuidv7, pinned: config.assistantThreadRetention, startedAt: Date.now(), now: () => Date.now() }), ...(mounted?.maintenanceTasks?.({ audit: privilegedAuditOf(seams), logger: io.logger, auditRetention }) ?? [])];
    await warnOfKeptChats({ store: openedStore, pinned: config.assistantThreadRetention, logger: io.logger });
    try {
      validateTasks(tasks);
    } catch (error) {
      if (error instanceof TaskConfigError) throw new StartupStop(error.message);
      throw error;
    }
    jobs = await (io.startJobRunner ?? startJobRunner)(
      config.databaseUrl,
      tasks,
      io.logger,
      () => io.logger.warn({ event: 'database.connection_error' }, 'database connection error'),
      { connectionTimeoutMs: config.connectTimeoutMs, addresses },
    );
    warnIfExposed(io.logger, config.host, isInContainer(env, io.fileExists ?? existsSync), identityMode);
    app = await buildApp({
      webRoot: config.webRoot,
      logger: io.logger,
      store,
      jobs,
      mapping: served,
      sourceTester: createSourceTester({ gate: gate.gate, mapping: served, store: observingStore, logger: io.logger }),
      gate: gate.gate,
      catalog: gate.catalog,
      seams,
      declaredTypesOf: servedTypes,
      extension,
      aiEnablement: enablement,
      pinnedRetention,
      pinnedThreadRetention: config.assistantThreadRetention,
      ...(identity === undefined ? {} : { identity }),
      server,
      extensionAvailable: extension === undefined && loader !== undefined,
      previewOn: extension !== undefined,
      agentOnly,
      // where no extension is loaded the status says why the agent is not there: the build has no agent code, or its switch is off
      agentUnavailable: extension !== undefined ? undefined : loader === undefined ? 'not in this build' : agentSettings.agent === 'off' ? 'switched off' : undefined,
      extensionAudit: audit.audit,
      patternHistory: historyQueue.sink,
      auditCounts: () => combinedCounts(queues),
      edition: decision.state === 'on' ? 'enterprise' : 'community',
      referenceKeys,
      watchlists,
      lookup,
      ...(io.lookupTransport === undefined ? {} : { lookupTransport: io.lookupTransport }),
      cursors,
      signingKey: deriveSigningKey(cursorKeyMaterial),
      auditPayloadKey: deriveAuditPayloadKey(cursorKeyMaterial),
      exportFiles,
      degreeVerdicts: usability,
      indexes: gate.indexes,
      schemaReads: schemaReadTally,
      reachability,
      stopPing: () => {
        devReloader?.stop();
        pingSchedule?.stop();
        firstContact?.stop();
      },
      // a first-contact check that was already running ends before the sources and the store are closed
      drainPing: async () => {
        await devReloader?.close();
        await pingSchedule?.drain();
        await firstContact?.drain();
      },
      closeSources: async () => {
        // the runs end first, each with its closing event, while the sources and the audit queues still take it
        await openedStores?.stopRuns?.();
        await gate.close();
        // its timer stops now; a pass under way is waited for after the queues, so that a slow removal cannot take the time the queued events have at shutdown
        const recordsClosed = runRecords?.close().catch(() => io.logger.warn({ event: 'run-records.removal_not_closed' }, 'the removal of old run records could not be closed'));
        await stopQueues([auditQueue, copyQueue, historyQueue, recordQueue], AUDIT_STOP_LIMIT_MS);
        await recordsClosed;
        await openedStores?.close();
        await auditStore?.close(AUDIT_STOP_LIMIT_MS);
      },
    });
    // the checks of the sources take a while, and a process whose rules were replaced meanwhile serves no one
    recordedAsTheFile(await store.recordedTypeRules(recordedAsTheFile.sourceIds));
    await app.listen({ host: config.host, port: io.portOverride ?? config.port });
    const pingIntervalMs = io.pingIntervalMs ?? PING_INTERVAL_MS;
    const logPingOutcomes = createPingOutcomeLog(io.logger);
    const startChecks = (): void => {
      const confirmRules = (sourceId: string) => servedTypes(sourceId).confirmRules?.();
      const contact = createFirstContact({ system: gate.system, mapping: served, store: observingStore, record: usability, logger: io.logger, intervalMs: pingIntervalMs, confirmRules });
      firstContact = contact;
      pingSchedule = startPingSchedule({
        ping: createScheduledPing({ system: gate.system, mapping: served, cache: reachability, confirmRules }),
        intervalMs: pingIntervalMs,
        onResults: async (results) => {
          logPingOutcomes(results);
          await applyPingResults(writingStore, io.logger, results, { mapping: served });
          await refreshUsability(openedStore, usability, served, startedAt, io.logger);
          contact.afterTick(results);
        },
        onFailure: () => io.logger.warn({ event: 'source.ping_failed' }, 'source ping failed'),
        onOverlap: () => io.logger.warn({ event: 'source.ping_overlap' }, 'source ping run has not ended before the next one is due'),
      });
    };
    startChecks();
    if (config.dev && switchable !== undefined && live !== undefined) {
      if (config.mappingPath === undefined) io.logger.warn({ event: 'mapping.dev_reload_nothing_to_watch' }, 'NEBURYX_DEV is 1 and NEBURYX_CONFIG is not set: there is no mapping file to watch');
      else {
        devReloader = createDevReloader({
          path: config.mappingPath,
          live,
          gate: switchable,
          openGate: (next) => (io.openSourceGate ?? createSourceGate)({ mapping: next, env, seams, savedLimits, declaredTypesOf: declaredTypesFor(next), logger: io.logger, cursors, referenceKeys, schemaReadTally, ...(extension?.askFolder === undefined ? {} : { fileQueries: fileQueryDepsOf(() => extension?.askFolder?.()) }) }),
          recordedRules: (sourceIds) => openedStore.recordedTypeRules(sourceIds),
          syncSources: (sources, condition) => openedStore.syncSources(sources, condition),
          reachability,
          pause: async () => {
            pingSchedule?.stop();
            firstContact?.stop();
            await pingSchedule?.drain();
            await firstContact?.drain();
          },
          resume: startChecks,
          extensionLoaded: extension !== undefined,
          logger: io.logger,
          ...(io.watch === undefined ? {} : { watch: io.watch }),
          ...(io.devReloadDebounceMs === undefined ? {} : { debounceMs: io.devReloadDebounceMs }),
        });
        io.logger.warn({ event: 'mapping.dev_reload_on' }, 'NEBURYX_DEV is 1: the mapping file is read again when it is saved; this is for development, not for production');
      }
    }
    // whatever the AI settings say and in every start: a stored run record can hold values of the source
    runRecords = await startRunRecordRemoval(loader, { ...auditContext, env, durable: audit.readAudit, queued: audit.audit, logger: io.logger });
    return { exitCode: 0, app, closeAdmission: () => auditStore?.closeAdmission() };
  } catch (error) {
    io.stderr.write(`${error instanceof IdentityStartError || error instanceof IdentityModeMismatchError || error instanceof SourceGateError || error instanceof StartupStop || error instanceof NotServedError ? error.message : describeStartFailure(error)}\n`);
    if (app) await app.close();
    else {
      await jobs?.stop();
      await openedStores?.stopRuns?.();
      await sourceGate?.close();
      await stopQueues([auditQueue, copyQueue, historyQueue, recordQueue], AUDIT_STOP_LIMIT_MS);
      await openedStores?.close();
      await auditStore?.close(AUDIT_STOP_LIMIT_MS);
      await store?.close();
    }
    return { exitCode: 1 };
  }
}
