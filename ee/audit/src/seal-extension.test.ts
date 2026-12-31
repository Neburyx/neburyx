import { EVIDENCE_SETTING_NAMES, type ExtensionLogger, type ExtensionTaskContext, type StoreContext } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { RETENTION_TASK_NAME } from './retention-task.js';
import { createAuditSealExtension, SEAL_TASK_NAME, type AuditSealDeps } from './seal-extension.js';
import { VERIFY_AUDIT_USAGE } from './verify-audit-command.js';
import { SealerError, type SealRun, type SealedWindow, type SealerOptions, type SealerPool } from './sealer.js';

const KEY_FILE = EVIDENCE_SETTING_NAMES.signingKeyFile;
const HASH = Buffer.alloc(32, 0xab);
const sealed = (seq: bigint, signed = false): SealedWindow => ({ seq, sealHash: HASH, windowStartMicros: 1797328800000000n, windowEndMicros: 1797329100000000n, eventCount: 3, signed });

interface Lines {
  readonly info: Array<{ fields: Record<string, unknown>; message: string }>;
  readonly error: Array<{ fields: Record<string, unknown>; message: string }>;
}

function logger(): { readonly logger: ExtensionLogger; readonly lines: Lines } {
  const lines: Lines = { info: [], error: [] };
  return {
    lines,
    logger: {
      warn: () => undefined,
      info: (fields, message) => void lines.info.push({ fields: { ...fields }, message }),
      error: (fields, message) => void lines.error.push({ fields: { ...fields }, message }),
    },
  };
}

const storeContext = (): StoreContext => ({ databaseUrl: 'postgres://app@127.0.0.1:1/x', poolSize: 4, connectionTimeoutMs: 1000, statementTimeoutMs: 2000, queryTimeoutMs: 3000, newId: () => 'id', onConnectionError: () => undefined });

interface Harness {
  readonly deps: AuditSealDeps;
  readonly configs: Array<Record<string, unknown>>;
  readonly options: SealerOptions[];
  readonly ended: number[];
}

function harness(seal: (options: SealerOptions) => Promise<SealRun>): Harness {
  const configs: Array<Record<string, unknown>> = [];
  const options: SealerOptions[] = [];
  const ended: number[] = [];
  return {
    configs,
    options,
    ended,
    deps: {
      createPool: (config) => {
        configs.push({ ...config });
        return { connect: () => Promise.reject(new Error('unused')), end: () => Promise.resolve(void ended.push(1)), on: () => undefined } as unknown as SealerPool & { end(): Promise<void>; on(event: 'error', listener: () => void): unknown };
      },
      seal: (_pool, given) => {
        options.push(given ?? {});
        return seal(given ?? {});
      },
    },
  };
}

async function started(deps: AuditSealDeps, env: Record<string, string | undefined> = {}) {
  const extension = createAuditSealExtension(deps);
  const configured = await extension.configure?.({} as never, env, {} as never);
  const { logger: given, lines } = logger();
  const stores = extension.openStores?.(storeContext());
  const context: ExtensionTaskContext = { audit: {} as never, logger: given, auditRetention: () => Promise.resolve({ days: 365, origin: 'default' as const }) };
  const tasks = extension.maintenanceTasks?.(context) ?? [];
  return { extension, configured, stores, tasks, lines };
}

describe('the audit seal extension', () => {
  it('provides the sealing task: every minute, once at start, on its own queue under its own key, one attempt', async () => {
    const { tasks } = await started(harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] })).deps);
    expect(tasks.map((task) => task.name)).toEqual([SEAL_TASK_NAME, RETENTION_TASK_NAME]);
    expect(tasks[0]).toMatchObject({ name: SEAL_TASK_NAME, schedule: '* * * * *', runAtStart: true, queue: 'audit-seals', jobKey: 'audit-seals', maxAttempts: 1 });
    expect(SEAL_TASK_NAME).toBe('audit-seals');
  });

  it('provides the retention task: once a day, never at start, on a queue of its own, one attempt', async () => {
    const { tasks } = await started(harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] })).deps);
    expect(tasks[1]).toMatchObject({ name: RETENTION_TASK_NAME, schedule: '47 2 * * *', queue: 'audit-retention', jobKey: 'audit-retention', maxAttempts: 1 });
    expect(tasks[1]?.runAtStart).toBeUndefined();
  });

  it('brings no route or migration of its own, and one command: verify-audit, which does not ask for the installation', () => {
    const extension = createAuditSealExtension(harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] })).deps);
    expect(extension.routeGroups).toEqual([]);
    expect(extension.migrationsDirectory).toBeUndefined();
    expect(extension.commands?.map((command) => [command.name, command.needsDeployment, command.usage])).toEqual([['verify-audit', undefined, VERIFY_AUDIT_USAGE]]);
  });

  describe('the verify-audit command', () => {
    const command = (run: Harness) => createAuditSealExtension(run.deps).commands?.[0];
    const quiet = harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] }));
    const streams = () => {
      const out: string[] = [];
      const err: string[] = [];
      return { io: { stdout: { write: (text: string) => void out.push(text) }, stderr: { write: (text: string) => void err.push(text) } }, out, err };
    };

    it.each([[undefined], [''], ['mysql://app@host/db'], ['not a url']])('is refused with exit 2 and no connection where DATABASE_URL is %j', async (value) => {
      const run = harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] }));
      const { io, err } = streams();
      expect(await command(run)?.run([], { DATABASE_URL: value }, io)).toBe(2);
      expect(err.join('')).toContain('DATABASE_URL must hold the connection string of the application database');
      expect(err.join('')).not.toContain('not a url');
      expect(run.configs).toEqual([]);
    });

    it('is refused for a wrong argument before any connection is made', async () => {
      const run = harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] }));
      const { io, err } = streams();
      expect(await command(run)?.run(['--bogus'], { DATABASE_URL: 'postgres://app:secret@127.0.0.1:1/x' }, io)).toBe(2);
      expect(err.join('')).toContain(VERIFY_AUDIT_USAGE);
      expect(run.configs).toEqual([]);
    });

    it('opens one connection with the limits of a check when it runs, fails with a fixed sentence when the database is unreachable, and closes it', async () => {
      const { io, err, out } = streams();
      expect(await command(quiet)?.run([], { DATABASE_URL: 'postgres://app:secret@127.0.0.1:1/x' }, io)).toBe(2);
      expect(err.join('')).toBe('the audit trail could not be read for the check\n');
      expect(out.join('')).toBe('');
      expect(quiet.configs[0]).toMatchObject({ connectionString: 'postgres://app:secret@127.0.0.1:1/x', max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 60_000 });
      expect(quiet.configs[0]?.['idle_in_transaction_session_timeout']).toBeGreaterThan(0);
      expect(quiet.ended).toEqual([1]);
    });
  });

  it('opens a small pool of its own with the idle-in-transaction limit and the limits of the application, and closes it', async () => {
    const run = harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] }));
    const { stores } = await started(run.deps);
    expect(run.configs).toHaveLength(1);
    expect(run.configs[0]).toMatchObject({ connectionString: 'postgres://app@127.0.0.1:1/x', max: 3, connectionTimeoutMillis: 1000, statement_timeout: 2000, query_timeout: 3000 });
    expect(run.configs[0]?.['idle_in_transaction_session_timeout']).toBeGreaterThan(0);
    await stores?.close();
    await stores?.close();
    expect(run.ended).toEqual([1]);
  });

  it('logs exactly one info line for each seal, with the event, the seq, the seal hash in hex and the window end, and nothing else', async () => {
    const run = harness(async (options) => {
      for (const seal of [sealed(7n), sealed(8n)]) options.onSealed?.(seal);
      return { instantMicros: 1n, seals: [], lockHeldMs: [] };
    });
    const { tasks, lines } = await started(run.deps);
    await tasks[0]?.run();
    expect(lines.info.map((line) => line.fields)).toEqual([
      { event: 'audit.seal', seq: 7, sealHash: HASH.toString('hex'), windowEnd: '2026-12-15T10:05:00.000000Z' },
      { event: 'audit.seal', seq: 8, sealHash: HASH.toString('hex'), windowEnd: '2026-12-15T10:05:00.000000Z' },
    ]);
    expect(lines.error).toEqual([]);
  });

  it('logs one error line with a fixed code, holds no other text, and fails the run, when the sealer fails', async () => {
    const run = harness(() => Promise.reject(new SealerError('SEAL_LOCK_BUSY', '55P03')));
    const { tasks, lines } = await started(run.deps);
    await expect(tasks[0]?.run()).rejects.toBeInstanceOf(SealerError);
    expect(lines.error).toHaveLength(1);
    expect(lines.error[0]?.fields).toEqual({ event: 'audit.seal_failed', code: 'SEAL_LOCK_BUSY' });
    expect(lines.info).toEqual([]);
  });

  it('logs a failure that is not its own with the code SEAL_FAILED and nothing of the error', async () => {
    const run = harness(() => Promise.reject(new Error('password=hunter2 for trace-9')));
    const { tasks, lines } = await started(run.deps);
    await expect(tasks[0]?.run()).rejects.toThrow('the audit seals could not be written');
    expect(JSON.stringify(lines.error)).not.toContain('hunter2');
    expect(lines.error[0]?.fields).toEqual({ event: 'audit.seal_failed', code: 'SEAL_FAILED' });
  });

  it('runs nothing before its pool is open', async () => {
    const run = harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] }));
    const extension = createAuditSealExtension(run.deps);
    const { logger: given } = logger();
    const tasks = extension.maintenanceTasks?.({ audit: {} as never, logger: given, auditRetention: () => Promise.resolve({ days: 365, origin: 'default' as const }) }) ?? [];
    await tasks[0]?.run();
    expect(run.options).toEqual([]);
  });

  it('seals without a signer when no key is configured', async () => {
    const run = harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] }));
    const { configured, tasks } = await started(run.deps);
    expect(configured).toEqual({ ok: true });
    await tasks[0]?.run();
    expect(run.options[0]?.sign).toBeUndefined();
  });

  it('refuses the start with the sentence of the evidence code, and none of the file, when the key file is refused', async () => {
    const run = harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] }));
    const { configured } = await started(run.deps, { [KEY_FILE]: 'relative/key.pem' });
    expect(configured?.ok).toBe(false);
    if (configured === undefined || configured.ok) return;
    expect(configured.problems).toEqual([`${KEY_FILE}: the path must be absolute`]);
  });

  it('refuses the start when the retention is not a whole number of days of at least 90, naming the setting and not the value', async () => {
    for (const value of ['89', '2147483648', 'a year']) {
      const { configured } = await started(harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] })).deps, { NEBURYX_AUDIT_RETENTION_DAYS: value });
      expect(configured).toEqual({ ok: false, problems: ['NEBURYX_AUDIT_RETENTION_DAYS: must be a whole number of days from 90 to 2147483647'] });
    }
  });

  it('names every setting that is refused', async () => {
    const { configured } = await started(harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] })).deps, { [KEY_FILE]: 'relative/key.pem', NEBURYX_AUDIT_RETENTION_DAYS: '1' });
    expect(configured).toMatchObject({ ok: false, problems: [`${KEY_FILE}: the path must be absolute`, expect.stringContaining('NEBURYX_AUDIT_RETENTION_DAYS')] });
  });

  it('passes the signer of the evidence key to the sealer when the key is ready', async () => {
    const { generateKeyPairSync } = await import('node:crypto');
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const folder = await mkdtemp(join(tmpdir(), 'seal-extension-'));
    try {
      const path = join(folder, 'key.pem');
      await writeFile(path, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
      const run = harness(() => Promise.resolve({ instantMicros: 1n, seals: [], lockHeldMs: [] }));
      const { configured, tasks } = await started(run.deps, { [KEY_FILE]: path });
      expect(configured).toEqual({ ok: true });
      await tasks[0]?.run();
      const sign = run.options[0]?.sign;
      expect(sign).toBeDefined();
      expect((await sign?.(Buffer.alloc(32, 1)))?.byteLength).toBe(64);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
