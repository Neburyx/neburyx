import { execFile } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_KEY_FILE_BYTES, createAuditSealExtension } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runExtensionCommand } from '../profile/extension-command.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { insertEvents, sealerDatabase, seconds } from '../testing/seal-fixtures.js';
import { asOwner, sealAndLog, sealedTrail } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;
const folder = mkdtempSync(join(tmpdir(), 'verify-command-'));

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  rmSync(folder, { recursive: true, force: true });
});

const moduleOf = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);

// the image's entry point gives the built command line the sealing code, and this file does the same
const entry = join(folder, 'entry.mjs');
writeFileSync(
  entry,
  `import { registerProfileExtension } from ${moduleOf('../../dist/profile/extension.js')};
registerProfileExtension({ load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => (await import(${moduleOf('../../../../ee/audit/dist/index.js')})).createAuditSealExtension() });
await import(${moduleOf('../../dist/cli.js')});`,
);

interface Run {
  readonly code: unknown;
  readonly stdout: string;
  readonly stderr: string;
}

function verifyAudit(databaseUrl: string | undefined, ...args: string[]): Promise<Run> {
  const env: Record<string, string> = { PATH: process.env['PATH'] ?? '', ...(databaseUrl === undefined ? {} : { DATABASE_URL: databaseUrl }) };
  return new Promise((resolve) => {
    execFile(process.execPath, [entry, 'verify-audit', ...args], { env }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
}

const counts = async (database: TestDatabase): Promise<readonly unknown[]> => rows(database.ownerUrl, 'SELECT (SELECT count(*) FROM audit_events)::int AS events, (SELECT count(*) FROM audit_seals)::int AS seals');
const openConnections = async (database: TestDatabase): Promise<readonly unknown[]> => rows(database.ownerUrl, `SELECT 1 FROM pg_stat_activity WHERE usename = $1`, [database.appRole]);

describe('neburyx verify-audit, as the built command line runs it with the sealing code', () => {
  it('passes on an untouched trail, exits 0, writes no row of any kind, and leaves no connection open', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4);
    const before = await counts(database);
    const run = await verifyAudit(database.appUrl);
    expect(run).toEqual({
      code: 0,
      stdout: ['PASS', 'range: seal 1 to seal 4 (4 seals)', 'chain: ok', 'events: checked against 4 seals', 'months not kept: none', 'signatures: not checked (no --public-key given)', 'anchors: not checked (no --log given)', ''].join('\n'),
      stderr: '',
    });
    expect(await counts(database)).toEqual(before);
    expect(await openConnections(database)).toEqual([]);
  });

  it('fails on an altered event, exits 1, names the seal and the window, and holds no event value', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4);
    await asOwner(database, `UPDATE audit_events SET action = 'graph.secret-action' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, ['2026-03-01T00:05:00Z', '2026-03-01T00:10:00Z']);
    const run = await verifyAudit(database.appUrl);
    expect(run.code).toBe(1);
    expect(run.stdout).toContain('FAIL\n  seal 2 (window 2026-03-01T00:05:00.000000Z to 2026-03-01T00:10:00.000000Z): events-changed:');
    expect(run.stdout + run.stderr).not.toMatch(/secret-action|graph\./u);
    expect(await openConnections(database)).toEqual([]);
  });

  it('takes a range and says what lies before it', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4);
    const run = await verifyAudit(database.appUrl, '--from', '2026-03-01T00:05:00Z', '--to', '2026-03-01T00:15:00Z');
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('range: seal 2 to seal 3 (2 seals)');
    expect(run.stdout).toContain('not checked: whatever the table holds for the seals before seal 2 (positions 1 to 1)');
  });

  it('takes the log of the real logger, which it checks, and a key file, which it holds against unsigned seals', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }, { at: seconds(2, 3) }]);
    const lines = await sealAndLog(database, 3);
    const log = join(folder, 'api.log');
    writeFileSync(log, `${lines.join('\n')}\n`);
    const passed = await verifyAudit(database.appUrl, '--log', log);
    expect(passed.code).toBe(0);
    expect(passed.stdout).toContain('anchors: matched 3 seals');
    writeFileSync(log, `${lines.filter((line) => !line.includes('"seq":2,')).join('\n')}\n`);
    const missing = await verifyAudit(database.appUrl, '--log', log);
    expect(missing.code).toBe(1);
    expect(missing.stdout).toContain('seal 2 (window');
    expect(missing.stdout).toContain('anchor-missing');
    const key = join(folder, 'key.pem');
    writeFileSync(key, generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }));
    const unsigned = await verifyAudit(database.appUrl, '--public-key', key);
    expect(unsigned.code).toBe(1);
    expect(unsigned.stdout).toContain('signature-missing');
    const absent = await verifyAudit(database.appUrl, '--public-key', join(folder, 'absent.pem'));
    expect(absent.code).toBe(2);
    expect(absent.stderr).toBe('--public-key (argument 1) cannot be read: it is missing, not a regular file, not readable or too large\n');
    const notAFile = await verifyAudit(database.appUrl, '--from', '2026-03-01', '--log', folder);
    expect(notAFile.code).toBe(2);
    expect(notAFile.stderr).toBe('--log (argument 3) cannot be read: it is missing, not a regular file, not readable or too large\n');
    const privateKey = join(folder, 'private.pem');
    writeFileSync(privateKey, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const refused = await verifyAudit(database.appUrl, '--public-key', privateKey);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('does not hold an Ed25519 public key');
    expect(refused.stderr).not.toContain('PRIVATE');
  });

  it('reads a key file of 64 KiB and refuses one a byte larger or one that is not a regular file', async () => {
    const { database } = await sealedTrail(postgres, [0], 2);
    const pem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const exact = join(folder, 'exact.pem');
    writeFileSync(exact, pem.padEnd(MAX_KEY_FILE_BYTES, '\n'));
    const read = await verifyAudit(database.appUrl, '--public-key', exact);
    expect(read.code).toBe(1);
    expect(read.stdout).toContain('signature-missing');
    const over = join(folder, 'over.pem');
    writeFileSync(over, pem.padEnd(MAX_KEY_FILE_BYTES + 1, '\n'));
    const refused = await verifyAudit(database.appUrl, '--public-key', over);
    expect([refused.code, refused.stdout]).toEqual([2, '']);
    expect(refused.stderr).toBe('--public-key (argument 1) cannot be read: it is missing, not a regular file, not readable or too large\n');
    const notAFile = await verifyAudit(database.appUrl, '--public-key', folder);
    expect([notAFile.code, notAFile.stdout]).toEqual([2, '']);
    expect(notAFile.stderr).toBe('--public-key (argument 1) cannot be read: it is missing, not a regular file, not readable or too large\n');
  });

  it('exits 2 with a sentence and no address or login when the database cannot be reached, and with the usage for a wrong argument', async () => {
    const unreachable = await verifyAudit('postgres://login:hunter2@127.0.0.1:1/audit');
    expect(unreachable.code).toBe(2);
    expect(unreachable.stderr).toBe('the audit trail could not be read for the check\n');
    expect(unreachable.stdout).toBe('');
    const wrong = await verifyAudit('postgres://login:hunter2@127.0.0.1:1/audit', '--to');
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toContain('usage: neburyx verify-audit');
    expect(wrong.stderr).not.toMatch(/hunter2|127\.0\.0\.1/u);
    const none = await verifyAudit(undefined);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain('DATABASE_URL must hold');
    const argumentsFirst = await verifyAudit(undefined, '--bogus');
    expect(argumentsFirst.code).toBe(2);
    expect(argumentsFirst.stderr).toContain('usage: neburyx verify-audit');
  });

  it('exits 2 and says no seal lies in the range on an empty trail', async () => {
    const { database } = await sealedTrail(postgres, [], 0);
    const run = await verifyAudit(database.appUrl);
    expect(run).toEqual({ code: 2, stdout: '', stderr: 'no seal lies in the range, and the trail holds no events: nothing was checked\n' });
  });

  it('writes no event value, hash, signature, log line or key text to either stream, with a marker in an event, in its detail and in the log, on a trail that fails with an event finding', async () => {
    const database = await sealerDatabase(postgres);
    const marker = 'MARKER-ZX81';
    await insertEvents(database, [{ at: seconds(0, 3) }, { at: seconds(1, 3) }]);
    const lines = await sealAndLog(database, 3);
    await asOwner(database, `UPDATE audit_events SET action = $3, detail = $4::jsonb WHERE at >= $1::timestamptz AND at < $2::timestamptz`, ['2026-03-01T00:00:00Z', '2026-03-01T00:05:00Z', `x.${marker}`, JSON.stringify({ note: marker })]);
    const log = join(folder, 'marked.log');
    writeFileSync(log, `${lines.join('\n')}\n{"event":"other","note":"${marker}"}\n`);
    const key = join(folder, 'marked.pem');
    writeFileSync(key, generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }));
    for (const args of [[], ['--log', log], ['--public-key', key], ['--public-key', key, '--log', log]]) {
      const run = await verifyAudit(database.appUrl, ...args);
      expect(run.code).toBe(1);
      expect(run.stdout).toContain('events-changed');
      expect(`${run.stdout}${run.stderr}`).not.toMatch(/MARKER|[0-9a-f]{32}|BEGIN|PUBLIC KEY/u);
    }
  });

  it('is found by the command runner of the application, with the sealing code in the sign-in composition, and gives the same exit codes', async () => {
    const { database } = await sealedTrail(postgres, [0, 1], 3);
    const out: string[] = [];
    const err: string[] = [];
    const io = { stdout: { write: (text: string) => void out.push(text) }, stderr: { write: (text: string) => void err.push(text) } };
    const loader = { load: () => Promise.resolve({ name: 'none', routeGroups: [] }), loadIdentity: () => Promise.resolve(createAuditSealExtension()) };
    expect(await runExtensionCommand(['verify-audit'], { DATABASE_URL: database.appUrl }, io, loader)).toBe(0);
    expect(out.join('')).toContain('PASS');
    await asOwner(database, `UPDATE audit_events SET action = 'changed' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, ['2026-03-01T00:00:00Z', '2026-03-01T00:05:00Z']);
    out.length = 0;
    expect(await runExtensionCommand(['verify-audit'], { DATABASE_URL: database.appUrl }, io, loader)).toBe(1);
    expect(out.join('')).toContain('FAIL');
    expect(await runExtensionCommand(['verify-audit', '--bogus'], { DATABASE_URL: database.appUrl }, io, loader)).toBe(2);
    expect(err.join('')).toContain('usage: neburyx verify-audit');
  });

  it('exits 2 with the fixed sentence, and reads no seal, where the database has no seal table', async () => {
    const { database } = await sealedTrail(postgres, [0], 2);
    await asOwner(database, 'ALTER TABLE audit_seals RENAME TO audit_seals_moved');
    const run = await verifyAudit(database.appUrl);
    expect(run).toEqual({ code: 2, stdout: '', stderr: 'the audit trail could not be read for the check\n' });
    expect(await openConnections(database)).toEqual([]);
  });
});
