import { fileURLToPath } from 'node:url';
import { EvidenceUnavailableError, type EvidencePackStore, type EvidenceUnavailableReason, type ProfileExtension } from '@neburyx/contracts';
import pg from 'pg';
import { evidenceCommands } from './commands.js';
import { createLocalEvidencePackStore } from './local-store.js';
import { loadEvidenceSettings, type EvidenceSettings } from './settings.js';

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL('../../migrations', import.meta.url));
const POOL_SIZE = 2;

type Reason = Exclude<EvidenceUnavailableReason, 'not-in-this-edition'>;

const unavailable = (reason: Reason): EvidencePackStore => {
  const refuse = (): Promise<never> => Promise.reject(new EvidenceUnavailableError(reason));
  return { availability: () => ({ available: false, reason }), append: refuse, read: refuse, list: refuse };
};

/**
 * The extension of the evidence pack code: the commands of the command line, the table of the stored packs, and the store itself once the two settings are in place. It mounts no route; the routes of the later features are added as route groups.
 */
export function createEvidenceExtension(): ProfileExtension {
  let settings: EvidenceSettings | undefined;
  let store: EvidencePackStore | undefined;

  return {
    name: 'evidence',
    routeGroups: [],
    commands: evidenceCommands,
    migrationsDirectory: MIGRATIONS_DIRECTORY,
    evidencePacks: () => {
      if (store !== undefined) return store;
      if (settings === undefined) return undefined;
      return settings.state === 'unconfigured' ? unavailable(settings.reason) : undefined;
    },
    configure: async (_ai, env) => {
      settings = await loadEvidenceSettings(env);
      return settings.state === 'refused' ? { ok: false, problems: settings.problems } : { ok: true };
    },
    openStores: (context) => {
      if (settings?.state !== 'ready') return { close: () => Promise.resolve() };
      const pool = new pg.Pool({
        connectionString: context.databaseUrl,
        max: POOL_SIZE,
        ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
        connectionTimeoutMillis: context.connectionTimeoutMs,
        statement_timeout: context.statementTimeoutMs,
        query_timeout: context.queryTimeoutMs,
      });
      pool.on('error', context.onConnectionError);
      store = createLocalEvidencePackStore({ directory: settings.directory, db: pool });
      let closing: Promise<void> | undefined;
      return {
        close: () => {
          store = undefined;
          return (closing ??= pool.end());
        },
      };
    },
  };
}
