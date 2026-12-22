import {
  AUDIT_RETENTION_SETTING,
  DEFAULT_AUDIT_RETENTION_DAYS,
  IDLE_IN_TRANSACTION_TIMEOUT_MS,
  MAX_AUDIT_RETENTION_DAYS,
  MIN_AUDIT_RETENTION_DAYS,
  parseAuditRetentionDays,
  type ExtensionLogger,
  type ProfileExtension,
} from '@neburyx/contracts';
import pg from 'pg';
import { loadSealSigning, type SealSigning } from './seal-signer.js';
import { isoOfMicros } from './event-lines.js';
import { loadSignatureSettings, type SignatureSettings } from './retention-signatures.js';
import { createRetentionStore } from './retention-store.js';
import { createRetentionTask } from './retention-task.js';
import { createVerifyAuditCommand, readKeyFile } from './verify-audit-command.js';
import { SealerError, sealDueWindows, type SealRun, type SealedWindow, type SealerOptions, type SealerPool } from './sealer.js';

export const SEAL_TASK_NAME = 'audit-seals';
const SEAL_SCHEDULE = '* * * * *';
// a retention check holds one connection for as long as it reads a month, beside the sealer's own
const SEAL_POOL_SIZE = 3;

type SealPool = SealerPool & { end(): Promise<void>; on(event: 'error', listener: () => void): unknown };

export interface AuditSealDeps {
  readonly createPool: (config: pg.PoolConfig) => SealPool;
  readonly seal: (pool: SealerPool, options?: SealerOptions) => Promise<SealRun>;
}

const defaultDeps: AuditSealDeps = { createPool: (config) => new pg.Pool(config), seal: sealDueWindows };

function logSeal(logger: ExtensionLogger, seal: SealedWindow): void {
  logger.info?.({ event: 'audit.seal', seq: Number(seal.seq), sealHash: seal.sealHash.toString('hex'), windowEnd: isoOfMicros(seal.windowEndMicros) }, 'audit seal written');
}

/** Seals the audit trail in 5-minute windows. Mounted with the sign-in code, so it runs only when a sign-in mode is set. */
export function createAuditSealExtension(deps: AuditSealDeps = defaultDeps): ProfileExtension {
  let signing: SealSigning = { state: 'unconfigured' };
  let pool: SealPool | undefined;
  let newId: (() => string) | undefined;
  let retentionDays = DEFAULT_AUDIT_RETENTION_DAYS;
  let oldSeals: SignatureSettings = { earlierKeys: [] };
  return {
    name: 'audit-seals',
    routeGroups: [],
    commands: [createVerifyAuditCommand((config) => deps.createPool(config))],
    configure: async (_settings, env) => {
      signing = await loadSealSigning(env);
      const days = parseAuditRetentionDays(env[AUDIT_RETENTION_SETTING]);
      if (days !== undefined) retentionDays = days;
      const problems = signing.state === 'refused' ? [...signing.problems] : [];
      const loaded = await loadSignatureSettings(env, readKeyFile, new Date());
      if (loaded.ok) oldSeals = loaded.value;
      else problems.push(...loaded.problems);
      if (days === undefined) problems.push(`${AUDIT_RETENTION_SETTING}: must be a whole number of days from ${MIN_AUDIT_RETENTION_DAYS} to ${MAX_AUDIT_RETENTION_DAYS}`);
      return problems.length === 0 ? { ok: true } : { ok: false, problems };
    },
    openStores: (context) => {
      const opened = deps.createPool({
        connectionString: context.databaseUrl,
        max: SEAL_POOL_SIZE,
        ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
        connectionTimeoutMillis: context.connectionTimeoutMs,
        statement_timeout: context.statementTimeoutMs,
        query_timeout: context.queryTimeoutMs,
        idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
      });
      opened.on('error', context.onConnectionError);
      pool = opened;
      newId = context.newId;
      let closing: Promise<void> | undefined;
      return {
        close: () => {
          pool = undefined;
          return (closing ??= opened.end());
        },
      };
    },
    maintenanceTasks: (context) => [
      {
        name: SEAL_TASK_NAME,
        schedule: SEAL_SCHEDULE,
        runAtStart: true,
        queue: SEAL_TASK_NAME,
        jobKey: SEAL_TASK_NAME,
        maxAttempts: 1,
        run: async () => {
          if (pool === undefined) return;
          try {
            await deps.seal(pool, {
              ...(signing.state === 'ready' ? { sign: signing.sign } : {}),
              onSealed: (seal) => logSeal(context.logger, seal),
            });
          } catch (error) {
            const code = error instanceof SealerError ? error.code : 'SEAL_FAILED';
            context.logger.error?.({ event: 'audit.seal_failed', code }, 'the audit seals could not be written');
            throw error instanceof SealerError ? error : new SealerError('SEAL_FAILED');
          }
        },
      },
      createRetentionTask({
        logger: context.logger,
        retentionDays: () => retentionDays,
        signatures: () => ({
          // earlier keys count only beside the key that signs today
          publicKeys: signing.state === 'ready' ? [signing.publicKeyPem, ...oldSeals.earlierKeys] : [],
          ...(oldSeals.signedFromMicros === undefined ? {} : { signedFromMicros: oldSeals.signedFromMicros }),
        }),
        run: () => (pool === undefined || newId === undefined ? undefined : { pool, store: createRetentionStore(pool), newId }),
      }),
    ],
  };
}
