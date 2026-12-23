import { fileURLToPath } from 'node:url';
import type { ExtensionCommandDeployment, ExtensionCommandTerminal } from '@neburyx/contracts';
import { createAppStore, STORE_QUERY_TIMEOUT_MS, STORE_STATEMENT_TIMEOUT_MS } from '../app-store.js';
import { AUDIT_WRITE_TIMEOUT_BOUNDS, parseAuditNumber } from '../audit/settings.js';
import { createCommandAuditStore } from '../audit/wiring.js';
import { ConfigError, parseCommandConfig } from '../config.js';
import { databaseMessage } from '../database-errors.js';
import { readStoredIdentityMode } from '../db/identity-repository.js';
import { CONNECTION_TIMEOUT_MS, createPool } from '../db/pool.js';
import { IdentityModeMismatchError } from '../identity/errors.js';
import { identityModeOf, signInFactsOf } from '../identity/mode.js';
import { parseServerSettings } from '../identity/server-settings.js';
import { uuidv7 } from '../identity/uuid.js';
import { MappingError } from '../mapping/diagnostics.js';
import { loadMappingFile } from '../mapping/load.js';
import { enterpriseDirectory } from '../migrate/enterprise-directory.js';
import type { ExtensionLoader } from './extension.js';

const SHIPPED_MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));
const AUDIT_TIMEOUT_KEY = 'NEBURYX_AUDIT_WRITE_TIMEOUT_MS';
/** One command does one thing, so it needs few connections. */
const COMMAND_POOL_SIZE = 2;

type OpenedCommandDeployment = { readonly deployment: ExtensionCommandDeployment; readonly close: () => Promise<void> } | { readonly refusal: string };

export type OpenCommandDeployment = (env: Readonly<Record<string, string | undefined>>, loader: ExtensionLoader, terminal: ExtensionCommandTerminal | undefined, migrationsDirectory?: string) => Promise<OpenedCommandDeployment>;

const ignore = (): void => undefined;

/**
 * Opens an installation for a command of the command line: the identity settings of the mapping file, the application database and the durable audit writer.
 * It refuses, writing nothing, when the file or a setting is invalid, the database cannot be reached or is not migrated, no API has started on it yet or it stores another identity mode. No sentence names an address, a login or a secret.
 */
export const openCommandDeployment: OpenCommandDeployment = async (env, loader, terminal, migrationsDirectory = SHIPPED_MIGRATIONS) => {
  let config;
  try {
    config = parseCommandConfig(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { refusal: error.message };
  }
  const auditWriteTimeoutMs = parseAuditNumber(env[AUDIT_TIMEOUT_KEY], AUDIT_WRITE_TIMEOUT_BOUNDS);
  if (auditWriteTimeoutMs === undefined) return { refusal: new ConfigError([AUDIT_TIMEOUT_KEY]).message };
  if (config.mappingPath === undefined) return { refusal: 'this command needs NEBURYX_CONFIG, the path of the mapping file' };
  let mapping;
  try {
    mapping = loadMappingFile(config.mappingPath);
  } catch (error) {
    if (!(error instanceof MappingError)) throw error;
    return { refusal: 'the mapping file could not be loaded; neburyx test-source shows why' };
  }

  const configured = identityModeOf(mapping);
  const enterprise = await enterpriseDirectory(env, mapping, loader);
  if (!enterprise.ok) return { refusal: enterprise.refusal };
  const refused = await refusalOfDatabase(config.databaseUrl, migrationsDirectory, enterprise.directory, configured);
  if (refused !== undefined) return { refusal: refused };

  const database = {
    databaseUrl: config.databaseUrl,
    poolSize: COMMAND_POOL_SIZE,
    connectionTimeoutMs: CONNECTION_TIMEOUT_MS,
    statementTimeoutMs: STORE_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: STORE_QUERY_TIMEOUT_MS,
    newId: uuidv7,
    onConnectionError: ignore,
  };
  const audit = createCommandAuditStore({
    ...database,
    statementTimeoutMs: Math.min(STORE_STATEMENT_TIMEOUT_MS, auditWriteTimeoutMs),
    queryTimeoutMs: Math.min(STORE_QUERY_TIMEOUT_MS, auditWriteTimeoutMs),
    auditWriteTimeoutMs,
    onWriteRefused: ignore,
  });
  const server = parseServerSettings(mapping.server);
  const publicOrigin = server.ok ? server.settings.publicAddress?.origin : undefined;
  const totpKeyEnv = mapping.auth?.totp_key_env;
  const signIn = { ...(publicOrigin === undefined ? {} : { publicOrigin }), ...(totpKeyEnv === undefined ? {} : { totpKeyEnv }), ...(mapping.links === undefined ? {} : { links: mapping.links }) };
  const sources = mapping.sources.map((source) => ({ id: source.id, entityTypes: source.entities.map((entity) => entity.type) }));
  return {
    deployment: { identityMode: configured, organization: signInFactsOf(mapping).organization, ...(configured === 'none' || Object.keys(signIn).length === 0 ? {} : { signIn }), sources, database, audit: audit.sink, ...(terminal === undefined ? {} : { terminal }) },
    close: () => audit.close(),
  };
};

async function refusalOfDatabase(url: string, migrationsDirectory: string, extensionMigrations: string | undefined, configured: ExtensionCommandDeployment['identityMode']): Promise<string | undefined> {
  const store = createAppStore(url, ignore, { migrationsDirectory, ...(extensionMigrations === undefined ? {} : { previewMigrationsDirectory: extensionMigrations }) });
  try {
    const { checks } = await store.readiness();
    if (checks.database !== 'ok') return 'the database could not be reached';
    if (checks.migrations !== 'ok') return 'the database has not been migrated; run neburyx migrate';
  } finally {
    await store.close();
  }
  const pool = createPool(url, ignore, { max: 1, statementTimeoutMs: STORE_STATEMENT_TIMEOUT_MS, queryTimeoutMs: STORE_QUERY_TIMEOUT_MS });
  try {
    const stored = await readStoredIdentityMode(pool);
    if (stored === undefined) return 'the database has no deployment yet; start the API once, then run this again';
    return stored === configured ? undefined : new IdentityModeMismatchError(stored, configured).message;
  } catch (error) {
    return databaseMessage(error)?.trimEnd() ?? 'the database could not be read';
  } finally {
    await pool.end();
  }
}
