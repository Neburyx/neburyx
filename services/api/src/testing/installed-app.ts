import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readyResponseSchema } from '@neburyx/contracts';
import { z } from 'zod';
import type { TestDatabase } from './postgres.js';
import { exportDirectory, webRoot } from './start-api.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const READY_MS = 30_000;
const STOP_MS = 5000;
const MIGRATE_MS = 30_000;
/** The longest a request of a test to the application may take. */
const REQUEST_MS = 30_000;

export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: chosen } = probe.address() as { port: number };
      probe.close(() => resolve(chosen));
    });
  });

const logLine = z.record(z.string(), z.unknown());
export const isReady = (text: string): boolean => {
  const answer = readyResponseSchema.safeParse(JSON.parse(text));
  return answer.success && answer.data.status === 'ready' && answer.data.checks.database === 'ok' && answer.data.checks.migrations === 'ok';
};

/** A request of the test to the application: it ends within the deadline and its body is read. */
export async function call(url: string, init: RequestInit = {}, limitMs = REQUEST_MS): Promise<{ readonly status: number; readonly headers: Headers; readonly text: string }> {
  const answer = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(limitMs), ...init });
  return { status: answer.status, headers: answer.headers, text: await answer.text() };
}

export const pairOf = (answer: { readonly headers: Headers }, name: string): string => answer.headers.getSetCookie().map((line) => line.split(';', 1)[0] ?? '').find((pair) => pair.startsWith(`${name}=`)) ?? '';

/** Who owns the application a test starts: it is ended with the case, and a case that ended starts nothing. */
interface AppOwner {
  readonly register: (stop: () => Promise<void>) => void;
  readonly mayStart: () => boolean;
}

export interface InstallOptions {
  readonly folder: string;
  readonly port: number;
  readonly database: TestDatabase;
  readonly mappingFile: string;
  /** Added to the environment of the application, which has nothing else of this process's own but `PATH`. */
  readonly environment?: Readonly<Record<string, string>>;
  /** The folder of the web files the application serves; the stand-in of the other tests where a page is not looked at. */
  readonly webFiles?: string;
  readonly owner: AppOwner;
}

/** The entry script of the image, as it is, with its paths made those of this checkout: it registers the enterprise code and runs the command named. */
function entrypoint(folder: string): string {
  const path = join(folder, 'entrypoint.mjs');
  const here = (relative: string): string => pathToFileURL(join(ROOT, relative)).href;
  writeFileSync(path, readFileSync(join(ROOT, 'deploy/docker/entrypoint.mjs'), 'utf8').replaceAll("'./dist/", `'${here('services/api/dist/')}`).replaceAll("'./ee/", `'${here('ee/')}`));
  return path;
}

/** The installed application as an operator runs it: `migrate`, then `api`, in a process of its own, over a database of its own. */
export async function installApp({ folder, port, database, mappingFile, environment = {}, webFiles = webRoot, owner }: InstallOptions) {
  const origin = `http://localhost:${port}`;
  const env: Record<string, string> = {
    PATH: process.env['PATH'] ?? '',
    DATABASE_URL: database.appUrl,
    DATABASE_MIGRATION_URL: database.ownerUrl,
    DATABASE_APP_ROLE: database.appRole,
    NEBURYX_CONFIG: mappingFile,
    NEBURYX_HOST: '127.0.0.1',
    NEBURYX_PORT: String(port),
    NEBURYX_WEB_ROOT: webFiles,
    NEBURYX_EXPORT_DIR: exportDirectory,
    ...environment,
  };
  const script = entrypoint(folder);
  execFileSync(process.execPath, [script, 'migrate'], { env, stdio: 'pipe', timeout: MIGRATE_MS });

  // nothing may answer at the address before this application does: an earlier one left running would be taken for it
  const taken = await call(`${origin}/readyz`).then(() => true, () => false);
  if (taken) throw new Error('something already answers at the address of the application');

  const lines: string[] = [];
  /** Lines of one stream, whole: each stream has its own partial line. */
  const reader = (): ((chunk: Buffer) => void) => {
    let pending = '';
    return (chunk) => {
      pending += chunk.toString('utf8');
      const complete = pending.split('\n');
      pending = complete.pop() ?? '';
      lines.push(...complete.filter((line) => line !== ''));
    };
  };
  if (!owner.mayStart()) throw new Error('the case ended before the application was started');
  const child: ChildProcess = spawn(process.execPath, [script, 'api'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let closed = false;
  let failedToStart: Error | undefined;
  child.once('close', () => (closed = true));
  child.once('error', (error) => (failedToStart = error));
  child.stdout?.on('data', reader());
  // what the application writes to stderr is a message of its start, not an event
  child.stderr?.resume();
  // owned from the moment it exists: a start that never gets ready still ends it
  const stop = async (): Promise<void> => {
    if (closed || child.pid === undefined) return;
    const ended = new Promise<void>((resolve) => child.once('close', () => resolve()));
    child.kill('SIGTERM');
    const killer = setTimeout(() => child.kill('SIGKILL'), STOP_MS);
    const gaveUp = new Promise<void>((resolve) => setTimeout(resolve, 2 * STOP_MS).unref());
    try {
      await Promise.race([ended, gaveUp.then(() => Promise.reject(new Error('the application did not end')))]);
    } finally {
      clearTimeout(killer);
    }
  };
  owner.register(stop);

  const deadline = Date.now() + READY_MS;
  const listening = (): boolean => lines.some((line) => line.startsWith('{') && String(logLine.parse(JSON.parse(line))['msg']).startsWith('Server listening'));
  for (;;) {
    if (failedToStart !== undefined) throw failedToStart;
    if (closed) throw new Error('the application stopped at its start');
    if (Date.now() > deadline) throw new Error('the application did not become ready');
    // ready is this application's own word that it listens, then its own answer: the port was free a moment before, not held
    if (listening() && (await call(`${origin}/readyz`, {}, Math.max(1, Math.min(REQUEST_MS, deadline - Date.now()))).then((answer) => answer.status === 200 && isReady(answer.text), () => false)) && !closed) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {
    origin,
    database,
    alive: () => !closed,
    logged: () => lines.flatMap((line) => (line.startsWith('{') ? [logLine.parse(JSON.parse(line))] : [])),
    /** A command of the host, as an operator types it after the name of the program, with its output. */
    command: (...args: readonly string[]): string => execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8', timeout: MIGRATE_MS }),
  };
}

