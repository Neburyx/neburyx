import { fileURLToPath } from 'node:url';
import { EvidenceUnavailableError, IDLE_IN_TRANSACTION_TIMEOUT_MS, type AuditSink, type EvidencePackStore, type EvidenceUnavailableReason, type ExtensionLogger, type ProfileExtension } from '@neburyx/contracts';
import pg from 'pg';
import { createCaptureRoute } from './capture-route.js';
import { createPackDownloadRoute, createPackReadRoute, type PackRoutesDeps } from './pack-routes.js';
import { createListRoutes } from './list-route.js';
import { evidenceCommands } from './commands.js';
import { createLocalEvidencePackStore } from './local-store.js';
import { purgeExpiredPacks, warnIfLoginCannotPurge } from './purge.js';
import { loadEvidenceSettings, type EvidenceSettings } from './settings.js';

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL('../../migrations', import.meta.url));
const POOL_SIZE = 2;
const PURGE_TASK_NAME = 'purge-expired-evidence-packs';
/** Every day at 03:53, apart from the four tasks of the application (03:17, 03:29, 03:41 and every ten minutes). */
const PURGE_SCHEDULE = '53 3 * * *';

type Reason = Exclude<EvidenceUnavailableReason, 'not-in-this-edition'>;

const unavailable = (reason: Reason): EvidencePackStore => {
  const refuse = (): Promise<never> => Promise.reject(new EvidenceUnavailableError(reason));
  return { availability: () => ({ available: false, reason }), append: refuse, read: refuse, readRecord: refuse, list: refuse, recordFinding: refuse, findings: refuse };
};

/**
 * The extension of the evidence pack code: the commands of the command line, the table of the stored packs, and the store itself once the two settings are in place. It mounts the routes that capture a pack, read its summary and download it; the list comes with its own feature.
 */
export function createEvidenceExtension(): ProfileExtension {
  let settings: EvidenceSettings | undefined;
  let store: EvidencePackStore | undefined;
  let durableAudit: AuditSink | undefined;
  let retentionDays: number | undefined;
  let pool: pg.Pool | undefined;
  let logger: ExtensionLogger | undefined;
  const current: PackRoutesDeps['current'] = () => {
    if (settings?.state === 'ready' && store !== undefined) return { ready: true, store, signer: settings.signer };
    return { ready: false, reason: settings?.state === 'unconfigured' ? settings.reason : 'not-configured' };
  };
  const packRoutes: PackRoutesDeps = { current, durable: () => durableAudit, logger: () => logger };

  return {
    name: 'evidence',
    routeGroups: [
      {
        routes: [
          createCaptureRoute({
            current,
            audit: () => durableAudit,
            logger: packRoutes.logger,
          }),
          createPackReadRoute(packRoutes),
          createPackDownloadRoute(packRoutes),
          ...createListRoutes({
            current: () => {
              if (settings?.state === 'ready' && store !== undefined) return { ready: true, store };
              return { ready: false, reason: settings?.state === 'unconfigured' ? settings.reason : 'not-configured' };
            },
            retentionDays: () => retentionDays,
          }),
        ],
      },
    ],
    attachDurableAudit: (writer) => {
      durableAudit = writer;
    },
    commands: evidenceCommands,
    attachLogger: (attached) => {
      logger = attached;
    },
    maintenanceTasks: (context) => [
      {
        name: PURGE_TASK_NAME,
        schedule: PURGE_SCHEDULE,
        run: async () => {
          if (settings?.state !== 'ready' || pool === undefined || retentionDays === undefined) return;
          await purgeExpiredPacks({ pool, audit: context.audit, directory: settings.directory, logger: context.logger }, retentionDays);
        },
      },
    ],
    migrationsDirectory: MIGRATIONS_DIRECTORY,
    evidencePacks: () => {
      // the status names the key that signs, by its public fingerprint
      if (store !== undefined) {
        const keyId = settings?.state === 'ready' ? settings.signer.keyId : undefined;
        return keyId === undefined ? store : { ...store, availability: () => ({ available: true, keyId }) };
      }
      if (settings === undefined) return undefined;
      return settings.state === 'unconfigured' ? unavailable(settings.reason) : undefined;
    },
    configure: async (_ai, env, context) => {
      retentionDays = context.retention?.evidencePacksDays;
      settings = await loadEvidenceSettings(env);
      return settings.state === 'refused' ? { ok: false, problems: settings.problems } : { ok: true };
    },
    openStores: (context) => {
      const connect = (): pg.Pool => {
        const created = new pg.Pool({
          connectionString: context.databaseUrl,
          max: POOL_SIZE,
          ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
          connectionTimeoutMillis: context.connectionTimeoutMs,
          statement_timeout: context.statementTimeoutMs,
          query_timeout: context.queryTimeoutMs,
          idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
        });
        created.on('error', context.onConnectionError);
        return created;
      };
      // the warning is due whenever a period is set, also when the settings leave the store unavailable
      const warn = async (using: pg.Pool): Promise<void> => {
        if (retentionDays !== undefined && logger !== undefined) await warnIfLoginCannotPurge(using, logger);
      };
      if (settings?.state !== 'ready') {
        return {
          close: () => Promise.resolve(),
          ready: async () => {
            if (retentionDays === undefined) return;
            const probe = connect();
            try {
              await warn(probe);
            } finally {
              await probe.end().catch(() => undefined);
            }
          },
        };
      }
      const opened = connect();
      pool = opened;
      store = createLocalEvidencePackStore({ directory: settings.directory, db: opened });
      let closing: Promise<void> | undefined;
      return {
        ready: () => warn(opened),
        close: () => {
          store = undefined;
          pool = undefined;
          return (closing ??= opened.end());
        },
      };
    },
  };
}
