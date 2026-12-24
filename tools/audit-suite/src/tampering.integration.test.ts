import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { removeFixtureFolders, rows } from '../../../services/api/src/testing/database.js';
import { useInstallations } from '../../../services/api/src/testing/installation.js';
import type { TestDatabase } from '../../../services/api/src/testing/postgres.js';
import { pastTheSecond } from '../../../services/api/src/testing/seal-fixtures.js';
import { verifyAudit, type Run } from '../../../services/api/src/testing/verify-command.js';
import { asOwner, sealAndLog } from '../../../services/api/src/testing/verify-fixtures.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const folder = mkdtempSync(join(tmpdir(), 'audit-tampering-'));
const PLANTED = 'graph.planted-value';
const PUT_BACK = ['DELETE FROM audit_events', 'INSERT INTO audit_events SELECT * FROM kept_events', 'DELETE FROM audit_seals', 'INSERT INTO audit_seals SELECT * FROM kept_seals'];
const COPY_OF_AN_EVENT = `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
  SELECT gen_random_uuid(), at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail FROM audit_events WHERE id = $1`;

/** Every text a value holds, however deep. */
const stringsIn = (value: unknown): readonly string[] => {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(stringsIn) : [];
};

interface Trail {
  readonly database: TestDatabase;
  /** The file that holds the lines the sealer logged. */
  readonly log: string;
  /** The last seal. */
  readonly last: number;
  /** The first two seals that hold events, with one event of each. */
  readonly first: { readonly seq: number; readonly event: string };
  readonly second: { readonly seq: number; readonly event: string };
  /** What the events hold, none of which a report may repeat. */
  readonly values: readonly string[];
}
let trail: Trail;

beforeAll(async () => {
  const app = await install('user_based');
  const session = await app.signIn(app.people.first);
  for (let read = 0; read < 3; read += 1) {
    await pastTheSecond();
    const answer = await app.call(session, { method: 'GET', url: '/v1/entities/demo/widget/W-1' });
    expect(answer.statusCode, answer.body).toBe(200);
  }
  const { database } = app;
  // the database's clock decides when a window has ended
  await vi.waitFor(async () => expect(await rows(database.ownerUrl, `SELECT now() >= date_trunc('second', max(at)) + interval '1 second' AS ended FROM audit_events`)).toEqual([{ ended: true }]), { timeout: 10_000, interval: 100 });
  const log = join(folder, 'api.log');
  writeFileSync(log, `${(await sealAndLog(database, 200, {}, { windowMicros: 1_000_000n })).join('\n')}\n`);
  const holding = await rows(
    database.ownerUrl,
    `SELECT s.seq::int AS seq, min(e.id::text) AS event FROM audit_seals s JOIN audit_events e ON e.at >= s.window_start AND e.at < s.window_end GROUP BY s.seq ORDER BY s.seq`,
  );
  const [first, second] = holding.map((row) => ({ seq: Number(row['seq']), event: String(row['event']) }));
  if (first === undefined || second === undefined) throw new Error('the events fell into fewer than two windows');
  const [end] = await rows(database.ownerUrl, 'SELECT max(seq)::int AS last FROM audit_seals');
  const events = await rows(database.ownerUrl, 'SELECT id::text, actor_id::text, actor_role, action, result, source_id, investigation_id::text, resource_type, resource_ref, trace_id, detail FROM audit_events');
  const values = [...new Set(events.flatMap(stringsIn))];
  await asOwner(database, 'CREATE TABLE kept_events AS SELECT * FROM audit_events');
  await asOwner(database, 'CREATE TABLE kept_seals AS SELECT * FROM audit_seals');
  trail = { database, log, last: Number(end?.['last']), first, second, values: [...values, 'W-1', PLANTED] };
}, 240_000);

afterAll(() => {
  removeFixtureFolders();
  rmSync(folder, { recursive: true, force: true });
});

interface Case {
  readonly tamper?: () => Promise<void>;
  readonly withLog?: boolean;
  /** Fails unless the report is the one this case has to get. */
  readonly expected: (run: Run) => void;
}

const change = (sql: string, values: () => readonly unknown[]) => () => asOwner(trail.database, sql, values());
const passes = (run: Run, ...lines: readonly string[]): void => {
  expect(run.code, run.stdout + run.stderr).toBe(0);
  for (const line of lines) expect(run.stdout).toContain(line);
};
const finds = (code: string, seq: () => number) => (run: Run): void => {
  expect(run.code, run.stdout + run.stderr).toBe(1);
  expect(run.stdout).toMatch(new RegExp(`^  seal ${seq()}( \\(window [^)]*\\))?: ${code}: `, 'm'));
};

const UNTOUCHED: Case = {
  withLog: true,
  expected: (run) => passes(run, `range: seal 1 to seal ${trail.last} (${trail.last} seals)`, `events: checked against ${trail.last} seals`, `anchors: matched ${trail.last} seals`),
};
const CHANGED_EVENT: Case = {
  tamper: change('UPDATE audit_events SET action = $2 WHERE id = $1', () => [trail.first.event, PLANTED]),
  expected: finds('events-changed', () => trail.first.seq),
};
const REMOVED_EVENT: Case = { tamper: change('DELETE FROM audit_events WHERE id = $1', () => [trail.first.event]), expected: finds('events-missing', () => trail.first.seq) };
const ADDED_EVENT: Case = { tamper: change(COPY_OF_AN_EVENT, () => [trail.first.event]), expected: finds('events-added', () => trail.first.seq) };
const MOVED_EVENT: Case = {
  tamper: change('UPDATE audit_events SET at = (SELECT at FROM audit_events WHERE id = $2) WHERE id = $1', () => [trail.first.event, trail.second.event]),
  expected: finds('events-missing', () => trail.first.seq),
};
const CHANGED_SEAL: Case = { tamper: change('UPDATE audit_seals SET event_count = event_count + 1 WHERE seq = $1', () => [trail.first.seq]), expected: finds('seal-changed', () => trail.first.seq) };
const REMOVED_MIDDLE_SEAL: Case = { tamper: change('DELETE FROM audit_seals WHERE seq = $1', () => [trail.second.seq]), expected: finds('seal-missing', () => trail.second.seq) };
const REMOVED_FIRST_SEAL: Case = { tamper: change('DELETE FROM audit_seals WHERE seq = 1', () => []), expected: finds('seal-missing', () => 1) };
const removeLastSeal = change('DELETE FROM audit_seals WHERE seq = $1', () => [trail.last]);
const REMOVED_LAST_SEAL_WITH_LOG: Case = { tamper: removeLastSeal, withLog: true, expected: finds('seal-missing', () => trail.last) };
const REMOVED_LAST_SEAL_WITHOUT_LOG: Case = {
  tamper: removeLastSeal,
  expected: (run) => passes(run, `range: seal 1 to seal ${trail.last - 1} `, 'anchors: not checked (no --log given)'),
};
const CASES = [UNTOUCHED, CHANGED_EVENT, REMOVED_EVENT, ADDED_EVENT, MOVED_EVENT, CHANGED_SEAL, REMOVED_MIDDLE_SEAL, REMOVED_FIRST_SEAL, REMOVED_LAST_SEAL_WITH_LOG, REMOVED_LAST_SEAL_WITHOUT_LOG];

/** Tampers with the trail as the owner of the tables, holds the report of the check to the case and puts the trail back. */
async function judge({ tamper, withLog = false, expected }: Case, check: typeof verifyAudit = verifyAudit): Promise<void> {
  const { database, log, values } = trail;
  passes(await verifyAudit(database.appUrl, '--log', log));
  try {
    await tamper?.();
    const run = await check(database.appUrl, ...(withLog ? ['--log', log] : []));
    expected(run);
    for (const value of values) expect(run.stdout + run.stderr).not.toContain(value);
  } finally {
    for (const statement of PUT_BACK) await asOwner(database, statement);
  }
}

describe('neburyx verify-audit on a trail the application wrote and the sealer sealed', () => {
  it('passes while nothing is touched, with the seal log matched', () => judge(UNTOUCHED));
  it('reports a changed event and its seal', () => judge(CHANGED_EVENT));
  it('reports a removed event and its seal', () => judge(REMOVED_EVENT));
  it('reports an event added into a sealed window', () => judge(ADDED_EVENT));
  it('reports an event moved to another window', () => judge(MOVED_EVENT));
  it('reports a changed seal', () => judge(CHANGED_SEAL));
  it('reports a seal removed from the middle of the chain', () => judge(REMOVED_MIDDLE_SEAL));
  it('reports a seal removed from the start of the chain', () => judge(REMOVED_FIRST_SEAL));
  it('reports a seal removed from the end of the chain when the seal log is given', () => judge(REMOVED_LAST_SEAL_WITH_LOG));
  it('says the anchors were not checked for a seal removed from the end with no seal log', () => judge(REMOVED_LAST_SEAL_WITHOUT_LOG));

  it('has no case that a check which passes everything gets through', async () => {
    const passesEverything = () => Promise.resolve({ code: 0, stdout: 'PASS\n', stderr: '' });
    for (const [at, entry] of CASES.entries()) await expect(judge(entry, passesEverything), `case ${at}`).rejects.toThrow();
  });
});
