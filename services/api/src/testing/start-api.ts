import pino from 'pino';
import { createMemoryAuditStore } from './memory-audit-store.js';
import { start, type StartIo, type StartResult } from '../start.js';
import { makeExportDirectory } from './export-directory.js';
import { makeWebRoot } from './web-root.js';

export const webRoot = makeWebRoot();
export const exportDirectory = makeExportDirectory();

export async function startApi(
  env: Readonly<Record<string, string | undefined>>,
  migrationsDirectory?: string,
  extra: Partial<StartIo> = {},
): Promise<{ readonly result: StartResult; readonly stderr: string }> {
  let stderr = '';
  // a test that supplies its own store has no database for the audit store either
  const auditStore = extra.openStore !== undefined && extra.openAuditStore === undefined ? { openAuditStore: () => createMemoryAuditStore() } : {};
  const result = await start(
    { NEBURYX_WEB_ROOT: webRoot, ...env },
    { stderr: { write: (text) => (stderr += text) }, logger: pino({ level: 'silent' }), defaultWebRoot: webRoot, defaultExportDirectory: exportDirectory, portOverride: 0, ...(migrationsDirectory === undefined ? {} : { migrationsDirectory }), ...auditStore, ...extra },
  );
  return { result, get stderr() { return stderr; } };
}

/** As `startApi`, keeping what the application logs, at every level. */
export async function startApiLogged(env: Readonly<Record<string, string | undefined>>) {
  let logged = '';
  const started = await startApi(env, undefined, { logger: pino({ level: 'trace' }, { write: (line: string) => (logged += line) }) });
  return { ...started, logged: () => logged };
}

export async function stopApi(result: StartResult): Promise<void> {
  if (result.exitCode === 0) await result.app.close();
}
