import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditVerifyError, createAnchorIndex, readAnchorFile, verifyAuditRange, type AuditVerification, type VerifyOptions } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { insertEvents, sealerDatabase, sealerPool, seconds } from '../testing/seal-fixtures.js';
import { asOwner, endOfWindow, sealAndLog } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;
const folder = mkdtempSync(join(tmpdir(), 'verify-anchors-'));

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  rmSync(folder, { recursive: true, force: true });
});

async function logged(): Promise<{ database: TestDatabase; lines: readonly string[] }> {
  const database = await sealerDatabase(postgres);
  await insertEvents(database, [{ at: seconds(0, 3) }, { at: seconds(2, 3) }]);
  return { database, lines: await sealAndLog(database, 5) };
}

async function check(database: TestDatabase, lines: readonly string[], options: VerifyOptions = {}): Promise<AuditVerification> {
  const index = createAnchorIndex();
  const path = join(folder, `${Math.random().toString(16).slice(2)}.log`);
  writeFileSync(path, `${lines.join('\n')}\n`);
  await readAnchorFile(path, index);
  const pool = sealerPool(database);
  try {
    return await verifyAuditRange(pool, { ...options, anchors: index });
  } finally {
    await pool.end();
  }
}

function describeFindings(result: AuditVerification): readonly unknown[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq]);
}

const isAnchor = (line: string): boolean => (JSON.parse(line) as { event?: unknown }).event === 'audit.seal';

describe('the anchors of the seals in a log', () => {
  it('are lines of the real logger, and every seal has one that matches: ok, and the result says anchors were checked', async () => {
    const { database, lines } = await logged();
    expect(lines.filter(isAnchor)).toHaveLength(5);
    expect(await check(database, lines)).toMatchObject({ outcome: 'ok', sealsChecked: 5, anchorsChecked: true });
  });

  it('are also found when each line has a prefix before the JSON, as a compose log has', async () => {
    const { database, lines } = await logged();
    expect(await check(database, lines.map((line) => `api-1  | ${line}`))).toMatchObject({ outcome: 'ok', anchorsChecked: true });
  });

  it('are read together from two files, as a rotated log is', async () => {
    const { database, lines } = await logged();
    const index = createAnchorIndex();
    const [older, newer] = [join(folder, 'older.log'), join(folder, 'newer.log')];
    writeFileSync(older, `${lines.slice(0, 3).join('\n')}\n`);
    writeFileSync(newer, `${lines.slice(3).join('\n')}\n`);
    await readAnchorFile(older, index);
    await readAnchorFile(newer, index);
    const pool = sealerPool(database);
    try {
      expect(await verifyAuditRange(pool, { anchors: index })).toMatchObject({ outcome: 'ok', sealsChecked: 5, anchorsChecked: true });
    } finally {
      await pool.end();
    }
  });

  it('are not checked when no log is given, and the result says so', async () => {
    const { database } = await logged();
    const pool = sealerPool(database);
    try {
      expect(await verifyAuditRange(pool)).toMatchObject({ outcome: 'ok', anchorsChecked: false });
    } finally {
      await pool.end();
    }
  });

  it('are missing for a seal the log does not have', async () => {
    const { database, lines } = await logged();
    const kept = lines.filter((line) => !isAnchor(line) || (JSON.parse(line) as { seq: number }).seq !== 3);
    expect(describeFindings(await check(database, kept))).toEqual([['anchor-missing', 3n]]);
  });

  it('are a mismatch for a seal whose logged hash is not its stored hash', async () => {
    const { database, lines } = await logged();
    const altered = lines.map((line) => (isAnchor(line) && (JSON.parse(line) as { seq: number }).seq === 4 ? JSON.stringify({ ...(JSON.parse(line) as object), sealHash: '12'.repeat(32) }) : line));
    expect(describeFindings(await check(database, altered))).toEqual([['anchor-mismatch', 4n]]);
  });

  it('are a mismatch when the log holds two different hashes for one seal, the sign of a chain written again', async () => {
    const { database, lines } = await logged();
    const second = lines.filter(isAnchor).map((line) => ({ ...(JSON.parse(line) as { seq: number }), sealHash: 'ef'.repeat(32) })).find((line) => line.seq === 2);
    expect(describeFindings(await check(database, [...lines, JSON.stringify(second)]))).toEqual([['anchor-mismatch', 2n]]);
  });

  it('are a seal missing from the table when the log holds seals after the last one in it, as after the tail of the chain was removed', async () => {
    const { database, lines } = await logged();
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq IN (4, 5)');
    expect(describeFindings(await check(database, lines))).toEqual([['seal-missing', 4n]]);
  });

  it('do not ask for a seal after the end of the range', async () => {
    const { database, lines } = await logged();
    expect(await check(database, lines, { toMicros: endOfWindow(2) })).toMatchObject({ outcome: 'ok', sealsChecked: 3, lastSeq: 3n });
  });

  it('are not asked for the seals before the start of the range', async () => {
    const { database, lines } = await logged();
    const kept = lines.filter((line) => !isAnchor(line) || (JSON.parse(line) as { seq: number }).seq > 2);
    expect(await check(database, kept, { fromMicros: endOfWindow(1) })).toMatchObject({ outcome: 'ok', sealsChecked: 3, firstSeq: 3n });
  });

  it('hold no event value, and a log that cannot be read is a fixed error', async () => {
    const { lines } = await logged();
    expect(Object.keys(JSON.parse(lines.filter(isAnchor)[0] ?? '{}') as object).sort()).toEqual(['event', 'hostname', 'level', 'msg', 'pid', 'sealHash', 'seq', 'time', 'windowEnd']);
    const error = await readAnchorFile(join(folder, 'absent.log'), createAnchorIndex()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuditVerifyError);
  });
});
