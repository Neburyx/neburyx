import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { appendAiNotes, purgeExpiredInvestigations } from '../db/investigations-repository.js';
import { rebindSource } from '../db/source-rebind-repository.js';
import { held, inTurn } from '../testing/held-row.js';
import { SECURE, type Installation, type Sent, type Session } from '../testing/installation.js';
import { SECURE_ORIGIN } from '../testing/sign-in-rig.js';
import { disable, events, everything, failure, opened, succeeds, transfer, useTransfers, versionOf } from '../testing/transfers.js';

const FORGET_CODE = 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1';
const { started } = useTransfers(FORGET_CODE);
const copying = useTransfers(FORGET_CODE, { env: { NEBURYX_AUDIT_SINKS: 'postgres,stdout' } });

const MANY = 1000;
const ownersOf = async (site: Installation): Promise<readonly string[]> => [...new Set((await site.sql('SELECT owner_id FROM investigations')).map((row) => String(row['owner_id'])))];
const ids = async (site: Installation): Promise<readonly string[]> => (await site.sql('SELECT id FROM investigations ORDER BY id')).map((row) => String(row['id']));
const userRow = (id: string) => ({ text: 'SELECT 1 FROM users WHERE id = $1 FOR UPDATE', values: [id] });
const investigationRow = (id: string | undefined) => ({ text: 'SELECT 1 FROM investigations WHERE id = $1 FOR UPDATE', values: [id] });
const both = <T>(order: 'transfer first' | 'change first', move: () => Promise<T>, change: () => Promise<T>): readonly (() => Promise<T>)[] => (order === 'transfer first' ? [move, change] : [change, move]);
const ORDERS = ['transfer first', 'change first'] as const;

/** A disabled account with work, ready to be moved. */
async function leaving(count = 1) {
  const rig = await started();
  for (let made = 0; made < count; made += 1) await opened(rig.site, rig.leaver);
  const version = await disable(rig.site, rig.admin, rig.leaver.userId);
  return { ...rig, version };
}

/** As many copies of the account's one investigation, each with its draft. */
async function multiply(site: Installation, total: number): Promise<void> {
  await site.sql(
    `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title, title_source, case_ref, starting_entity_type, starting_stable_id)
     SELECT gen_random_uuid(), source_id, source_identity_hash, owner_id, title, title_source, case_ref, starting_entity_type, starting_stable_id FROM investigations CROSS JOIN generate_series(2, $1::int)`,
    [total],
  );
  await site.sql(
    `INSERT INTO saved_views (id, investigation_id, kind, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, saved_access)
     SELECT gen_random_uuid(), i.id, 'draft', d.layout, d.query_context, d.mapping_hash, d.content_hash, d.node_count, d.edge_count, d.counts_policy_version, d.created_by, d.saved_access
     FROM investigations i CROSS JOIN LATERAL (SELECT * FROM saved_views WHERE kind = 'draft' LIMIT 1) d WHERE NOT EXISTS (SELECT 1 FROM saved_views v WHERE v.investigation_id = i.id)`,
  );
}

async function onPool<T>(site: Installation, work: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: site.database.appUrl, max: 2 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

/** How many sessions of the database wait for a lock, as its administrator sees them. */
async function locksWaited(site: Installation): Promise<number> {
  const watcher = new pg.Client({ connectionString: site.database.adminUrl });
  await watcher.connect();
  try {
    return (await watcher.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount ?? 0;
  } finally {
    await watcher.end();
  }
}

/** Stops every write of an investigation or a view at its commit, with its locks held, until the answer is called. */
async function pausedAtCommit(site: Installation): Promise<() => Promise<void>> {
  await site.sql(`CREATE FUNCTION wait_at_commit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_advisory_xact_lock(4242); RETURN NULL; END'`);
  for (const table of ['investigations', 'saved_views']) await site.sql(`CREATE CONSTRAINT TRIGGER wait_at_commit AFTER INSERT OR UPDATE ON ${table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wait_at_commit()`);
  const holder = new pg.Client({ connectionString: site.database.ownerUrl });
  await holder.connect();
  await holder.query('SELECT pg_advisory_lock(4242)');
  return () => holder.end();
}

describe('two transfers of one account at once', () => {
  it.each(['one recipient', 'two recipients'])('stores one of them, to %s', async (to) => {
    const { site, admin, leaver, heir, version } = await leaving(2);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [heir.userId]);

    const answers = await held(site, leaver.userId, 2, () => [transfer(site, admin, leaver.userId, admin.userId, version), transfer(site, heir, leaver.userId, to === 'one recipient' ? admin.userId : heir.userId, version)]);

    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect(answers.filter((answer) => answer.statusCode === 409).map(failure)).toEqual([[409, 'CONFLICT', 'stale-version']]);
    expect(await ownersOf(site)).toHaveLength(1);
    expect(await events(site)).toHaveLength(3);
  });

  it.each(ORDERS)('moves nothing back where the two go opposite ways, %s', async (order) => {
    const { site, admin, leaver, heir, version } = await leaving();
    const heirVersion = await versionOf(site, heir.userId);

    const answers = await inTurn(site, userRow(admin.userId), both(order, () => transfer(site, admin, leaver.userId, heir.userId, version), () => transfer(site, admin, heir.userId, leaver.userId, heirVersion)));

    const [forth, back] = order === 'transfer first' ? answers : [...answers].reverse();
    expect(forth?.statusCode).toBe(200);
    expect(back && failure(back)).toEqual([409, 'CONFLICT', 'account-active']);
    expect(await ownersOf(site)).toEqual([heir.userId]);
  });
});

describe('a transfer beside a change of an account', () => {
  const CHANGES = {
    'the recipient is disabled': async ({ site, admin, heir }: Awaited<ReturnType<typeof leaving>>) => {
      const expectedVersion = await versionOf(site, heir.userId);
      return () => site.call(admin, { method: 'POST', url: `/v1/admin/users/${heir.userId}/disable`, payload: { expectedVersion } });
    },
    'the recipient becomes a viewer': async ({ site, admin, heir }: Awaited<ReturnType<typeof leaving>>) => {
      const expectedVersion = await versionOf(site, heir.userId);
      return () => site.call(admin, { method: 'PUT', url: `/v1/admin/users/${heir.userId}/role`, payload: { role: 'viewer', expectedVersion } });
    },
    'the account is enabled': async ({ site, admin, leaver, version }: Awaited<ReturnType<typeof leaving>>) => () => site.call(admin, { method: 'POST', url: `/v1/admin/users/${leaver.userId}/enable`, payload: { expectedVersion: version } }),
  };
  const cases = ORDERS.flatMap((order) => (Object.keys(CHANGES) as (keyof typeof CHANGES)[]).map((what) => [what, order] as const));

  it.each(cases)('leaves nobody who may not hold work holding it: %s, %s', async (what, order) => {
    const rig = await leaving();
    const { site, admin, leaver, heir, version } = rig;
    const change = await CHANGES[what](rig);

    const answers = await inTurn(site, userRow(admin.userId), both(order, () => transfer(site, admin, leaver.userId, heir.userId, version), change));
    const [moved, changed] = order === 'transfer first' ? answers : [...answers].reverse();

    const refusedAs = what === 'the account is enabled' ? 'account-active' : 'recipient-not-eligible';
    if (order === 'transfer first') {
      expect(moved?.statusCode, moved?.body).toBe(200);
      if (what === 'the account is enabled') expect(changed && failure(changed)).toEqual([409, 'CONFLICT', 'stale-version']);
      else expect(changed?.statusCode, changed?.body).toBe(200);
      expect(await ownersOf(site)).toEqual([heir.userId]);
    } else {
      expect(changed?.statusCode, changed?.body).toBe(200);
      expect(moved && failure(moved)).toEqual([409, 'CONFLICT', refusedAs]);
      expect(await ownersOf(site)).toEqual([leaver.userId]);
    }
  });

  it.each(ORDERS.flatMap((order) => (['the account', 'the recipient'] as const).map((whose) => [whose, order] as const)))('finishes beside a grant save of %s, %s', async (whose, order) => {
    const { site, admin, leaver, heir, version } = await leaving();
    const person = whose === 'the account' ? leaver.userId : heir.userId;
    const grantsVersion = Number((await site.sql('SELECT grants_version FROM users WHERE id = $1', [person]))[0]?.['grants_version']);

    const answers = await inTurn(site, userRow(admin.userId), both(order, () => transfer(site, admin, leaver.userId, heir.userId, version), () => site.call(admin, { method: 'PUT', url: `/v1/admin/users/${person}/grants`, payload: { expectedVersion: grantsVersion, changes: [{ sourceId: 'demo', held: false, sensitive: false }] } })));

    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200]);
    expect(await ownersOf(site)).toEqual([heir.userId]);
  });
});

describe('a transfer beside the other holders of investigation rows', () => {
  it.each(ORDERS)('finishes beside a rebind of the source, which takes the rows in the same order, %s', async (order) => {
    const { site, admin, leaver, heir, version } = await leaving(3);
    const [source] = await site.sql("SELECT identity_hash FROM sources WHERE id = 'demo'");
    const identity = String(source?.['identity_hash']);
    await site.sql("UPDATE investigations SET source_identity_hash = repeat('0', 64)");
    await site.sql(`INSERT INTO source_checks (id, source_id, checked_at, outcome, read_only_check, report, identity_hash) VALUES (gen_random_uuid(), 'demo', now(), 'pass', 'not-verified', '{"server":{}}', $1)`, [identity]);
    const rows = await ids(site);

    await onPool(site, async (pool) => {
      const answers = await inTurn(
        site,
        investigationRow(rows[1]),
        both<unknown>(order, () => transfer(site, admin, leaver.userId, heir.userId, version), () => rebindSource(pool, 'demo', identity, () => Promise.resolve())),
      );
      expect(answers).toEqual(expect.arrayContaining([{ outcome: 'rebound', count: 3 }, expect.objectContaining({ statusCode: 200 })]));
    });
    expect(await ownersOf(site)).toEqual([heir.userId]);
  });

  it('is not waited for by the purge, which passes over the rows it holds and takes them afterwards', async () => {
    const { site, admin, leaver, heir, version } = await leaving(2);
    const rows = await ids(site);
    await site.sql("UPDATE investigations SET deleted_at = now() - interval '2 days', purge_after = now() - interval '1 day' WHERE id = $1", [rows[0]]);

    await onPool(site, async (pool) => {
      const purge = () => purgeExpiredInvestigations(pool, () => Promise.resolve());
      let purged: number | undefined;
      const holder = new pg.Client({ connectionString: site.database.ownerUrl });
      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(investigationRow(rows[1]).text, [rows[1]]);
        const moving = transfer(site, admin, leaver.userId, heir.userId, version);
        await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(1);
        purged = await purge();
        await holder.query('COMMIT');
        expect((await moving).statusCode).toBe(200);
      } finally {
        await holder.end();
      }
      expect(purged).toBe(0);
      expect(await purge()).toBe(1);
    });
  });
});

describe('an investigation made while its owner is disabled', () => {
  const create = (site: Installation, session: Session) => () => site.call(session, { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } } });
  const disablingOf = async (site: Installation, admin: Session, id: string) => {
    const expectedVersion = await versionOf(site, id);
    return () => site.call(admin, { method: 'POST', url: `/v1/admin/users/${id}/disable`, payload: { expectedVersion } });
  };

  it('is stored before the disable, which waits for it, and is moved with the rest', async () => {
    const { site, admin, leaver, heir } = await started();
    const release = await pausedAtCommit(site);
    const making = create(site, leaver)();
    await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(1);
    const disabling = (await disablingOf(site, admin, leaver.userId))();
    await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(2);
    await release();

    expect([(await making).statusCode, (await disabling).statusCode]).toEqual([201, 200]);
    expect((await transfer(site, admin, leaver.userId, heir.userId, await versionOf(site, leaver.userId))).statusCode).toBe(200);
    expect(await ownersOf(site)).toEqual([heir.userId]);
  });

  it('waits for a disable of its owner that is being stored, and is refused as a signed-out request', async () => {
    const { site, leaver } = await started();

    const [made] = await held(site, leaver.userId, 1, () => [create(site, leaver)()], "UPDATE users SET status = 'disabled' WHERE id = $1");

    expect(made && failure(made)).toEqual([401, 'UNAUTHENTICATED', undefined]);
    expect(await ids(site)).toEqual([]);
  });

  it('does not wait for another one by the same person', async () => {
    const { site, leaver } = await started();
    const holder = new pg.Client({ connectionString: site.database.ownerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [leaver.userId]);
      const made = await Promise.all([create(site, leaver)(), create(site, leaver)()]);
      expect(made.map((answer) => answer.statusCode)).toEqual([201, 201]);
    } finally {
      await holder.end();
    }
  });
});

interface Work {
  readonly id: string;
  readonly version: number;
  readonly draftVersion: number;
  readonly viewId: string;
  readonly draft: object;
}

/** One investigation of the account with one saved view, and what a write to it has to name. */
async function worked(site: Installation, session: Session): Promise<Work> {
  const id = await opened(site, session);
  const read = async () => (await succeeds(site, session, { method: 'GET', url: `/v1/investigations/${id}` })).json() as { investigation: { version: number }; draft: { version: number; layout: object; queryContext: object }; basis?: string };
  const before = await read();
  const view = (await succeeds(site, session, { method: 'POST', url: `/v1/investigations/${id}/views`, payload: { name: 'Kept', notes: null }, headers: { 'if-match': `"${before.draft.version}"` } })).json() as { view: { id: string } };
  const now = await read();
  const draft = { layout: now.draft.layout, queryContext: now.draft.queryContext, notes: 'Written late', ...(now.basis === undefined ? {} : { basis: now.basis }) };
  return { id, version: now.investigation.version, draftVersion: now.draft.version, viewId: view.view.id, draft };
}

type Write = (work: Work) => Sent;
const guard = (version: number) => ({ 'if-match': `"${version}"` });
const WRITES: Readonly<Record<string, Write>> = {
  'a draft save': (work) => ({ method: 'PUT', url: `/v1/investigations/${work.id}/draft`, payload: work.draft, headers: guard(work.draftVersion) }),
  'a view save': (work) => ({ method: 'POST', url: `/v1/investigations/${work.id}/views`, payload: { name: 'Late', notes: null }, headers: guard(work.draftVersion) }),
  'a view rename': (work) => ({ method: 'PUT', url: `/v1/investigations/${work.id}/views/${work.viewId}`, payload: { name: 'Renamed late' }, headers: guard(1) }),
  'a view delete': (work) => ({ method: 'POST', url: `/v1/investigations/${work.id}/views/${work.viewId}/delete`, payload: {}, headers: guard(1) }),
  'a rename': (work) => ({ method: 'PUT', url: `/v1/investigations/${work.id}`, payload: { title: 'Renamed late', expectedVersion: work.version } }),
  'a close': (work) => ({ method: 'POST', url: `/v1/investigations/${work.id}/status`, payload: { status: 'closed', expectedVersion: work.version } }),
};
const DELETE: Write = (work) => ({ method: 'DELETE', url: `/v1/investigations/${work.id}`, headers: guard(work.version) });
const STATE = 'SELECT i.owner_id, i.version, i.title, i.status, i.deleted_at, v.kind, v.name, v.notes, v.version AS view_version, v.deleted_at AS view_deleted FROM investigations i JOIN saved_views v ON v.investigation_id = i.id ORDER BY v.id';
/** What a write changes, without the owner, which the move changes, and the counters. */
const kept = (row: Record<string, unknown>) => [row['title'], row['status'], row['deleted_at'] !== null, row['kind'], row['name'], row['notes'], row['view_deleted'] !== null];
const content = async (site: Installation) => (await site.sql(STATE)).map(kept);

/** The request is admitted, its headers read and its session accepted, and its body is held back until the answer is asked for. */
async function admitted(site: Installation, session: Session, sent: Sent): Promise<() => Promise<{ statusCode: number; json: () => unknown }>> {
  if (!site.app.server.listening) await site.app.listen({ port: 0, host: '127.0.0.1' });
  await site.age(session);
  const seen = async () => String((await site.sql('SELECT last_seen_at FROM sessions WHERE user_id = $1', [session.userId]))[0]?.['last_seen_at']);
  const before = await seen();
  const body = JSON.stringify(sent.payload);
  const request = httpRequest({
    host: '127.0.0.1',
    port: (site.app.server.address() as AddressInfo).port,
    method: sent.method,
    path: sent.url,
    headers: { ...SECURE, origin: SECURE_ORIGIN, 'sec-fetch-site': 'same-origin', cookie: session.cookie, 'x-neburyx-proof': session.proof, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...sent.headers },
  });
  const answer = new Promise<{ statusCode: number; json: () => unknown }>((resolve, reject) => {
    request.on('error', reject);
    request.on('response', (response) => {
      let text = '';
      response.on('data', (part: Buffer) => (text += part.toString()));
      response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, json: () => JSON.parse(text) as unknown }));
    });
  });
  request.flushHeaders();
  await expect.poll(seen).not.toBe(before);
  return () => {
    request.end(body);
    return answer;
  };
}

describe('a write of the account that was admitted before it was disabled', () => {
  it.each(Object.entries({ ...WRITES, 'a delete': DELETE }))('is stored before the move where it is committing as the account is disabled: %s', async (_what, write) => {
    const { site, admin, leaver, heir } = await started();
    const work = await worked(site, leaver);
    const before = await content(site);
    const release = await pausedAtCommit(site);
    const writing = site.call(leaver, write(work));
    await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(1);
    const version = await disable(site, admin, leaver.userId);
    const moving = transfer(site, admin, leaver.userId, heir.userId, version);
    await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(2);
    await release();

    const [written, moved] = await Promise.all([writing, moving]);

    // stored, and the answer still withheld from an account that is disabled by the time it leaves
    expect(failure(written)).toEqual([401, 'UNAUTHENTICATED', undefined]);
    expect(moved.statusCode, moved.body).toBe(200);
    expect(await content(site)).not.toEqual(before);
    expect(await ownersOf(site)).toEqual([heir.userId]);
  });

  it.each(Object.entries({ ...WRITES, 'a delete': DELETE }))('is refused where it still waits for the row as the account is disabled: %s', async (_what, write) => {
    const { site, admin, leaver, heir } = await started();
    const work = await worked(site, leaver);
    const holder = new pg.Client({ connectionString: site.database.ownerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(investigationRow(work.id).text, [work.id]);
      const writing = site.call(leaver, write(work));
      await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(1);
      const version = await disable(site, admin, leaver.userId);
      const before = await site.sql(STATE);
      const moving = transfer(site, admin, leaver.userId, heir.userId, version);
      await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(2);
      await holder.query('COMMIT');

      const [written, moved] = await Promise.all([writing, moving]);

      expect(failure(written)).toEqual([401, 'UNAUTHENTICATED', undefined]);
      expect(moved.statusCode, moved.body).toBe(200);
      expect(await content(site)).toEqual(before.map(kept));
    } finally {
      await holder.end();
    }
    expect(await ownersOf(site)).toEqual([heir.userId]);
  });

  it.each(Object.entries(WRITES))('writes nothing where the move is stored first: %s', async (_what, write) => {
    const { site, admin, leaver, heir } = await started();
    const work = await worked(site, leaver);
    const late = await admitted(site, leaver, write(work));
    const version = await disable(site, admin, leaver.userId);
    expect((await transfer(site, admin, leaver.userId, heir.userId, version)).statusCode).toBe(200);
    const moved = await site.sql(STATE);

    const answer = await late();

    expect(failure(answer)).toEqual([404, 'NOT_FOUND', undefined]);
    expect(await site.sql(STATE)).toEqual(moved);
  });

  it('adds no AI note where the move is stored first', async () => {
    const { site, admin, leaver, heir } = await started();
    const work = await worked(site, leaver);
    const version = await disable(site, admin, leaver.userId);
    await transfer(site, admin, leaver.userId, heir.userId, version);
    const moved = await everything(site);

    const appended = await onPool(site, (pool) =>
      appendAiNotes(pool, { investigationId: work.id, ownerId: leaver.userId, expectedVersion: work.draftVersion, maxEntries: 5, contentHashOf: () => 'unused', entry: { tokenId: 'late' } as never }),
    );

    expect(appended).toEqual({ outcome: 'not-found' });
    expect(await everything(site)).toEqual(moved);
  });
});

describe('an account that owns many investigations', () => {
  const heavy = async (rigs: typeof started) => {
    const rig = await rigs();
    await opened(rig.site, rig.leaver);
    await multiply(rig.site, MANY);
    return { ...rig, version: await disable(rig.site, rig.admin, rig.leaver.userId) };
  };

  it('is moved whole, and loses no copy of an event on standard output', async () => {
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((...args: Parameters<typeof process.stdout.write>) => {
      const [text] = args;
      if (typeof text !== 'string' || !text.includes('"action":')) return write(...args);
      lines.push(text);
      const done = args.find((each): each is (error?: Error | null) => void => typeof each === 'function');
      done?.();
      return true;
    });
    try {
      const { site, admin, leaver, heir, version } = await heavy(copying.started);

      expect((await transfer(site, admin, leaver.userId, heir.userId, version)).statusCode).toBe(200);

      await expect.poll(() => lines.filter((line) => line.includes('"action":"investigation.transfer"')).length, { timeout: 20_000 }).toBe(MANY);
      expect(await events(site)).toHaveLength(MANY + 1);
      expect(await ownersOf(site)).toEqual([heir.userId]);
    } finally {
      spy.mockRestore();
    }
  });

  it('moves nothing where the events do not fit the audit write limit', async () => {
    const { site, admin, leaver, heir, version } = await heavy(started);
    await site.sql(`CREATE FUNCTION slow_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_sleep(0.006); RETURN NEW; END'`);
    await site.sql(`CREATE TRIGGER slow_audit BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.action = 'investigation.transfer') EXECUTE FUNCTION slow_audit()`);
    const before = await everything(site);

    const answer = await transfer(site, admin, leaver.userId, heir.userId, version);

    expect(failure(answer)).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(await everything(site)).toEqual(before);
  });

  it('moves nothing where a row stays locked past the statement limit, and can be sent again', async () => {
    const { site, admin, leaver, heir, version } = await leaving();
    const [id] = await ids(site);
    const holder = new pg.Client({ connectionString: site.database.ownerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(investigationRow(id).text, [id]);

      expect(failure(await transfer(site, admin, leaver.userId, heir.userId, version))).toEqual([500, 'INTERNAL_ERROR', undefined]);
    } finally {
      await holder.end();
    }
    expect(await events(site)).toEqual([]);
    expect((await transfer(site, admin, leaver.userId, heir.userId, version)).statusCode).toBe(200);
  });
});
