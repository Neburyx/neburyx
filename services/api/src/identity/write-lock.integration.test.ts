import { randomUUID } from 'node:crypto';
import { agentPlanResponseSchema, entityViewKey, investigationResponseSchema, openInvestigationResponseSchema, savedPatternSchema } from '@neburyx/contracts';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CAPABILITIES_ID } from '../gate/templates/capabilities.js';
import { PRIVILEGES_ID } from '../gate/templates/privileges.js';
import { DEGREE_PROBE_ID } from '../gate/templates/degree-probe.js';
import { SCHEMA_INDEXES_ID } from '../gate/templates/schema-indexes.js';
import { SCHEMA_TOKENS_ID } from '../gate/templates/schema-tokens.js';
import { STABLE_ID_DUPLICATES_ID } from '../gate/templates/stable-id-duplicates.js';
import { createLookupTransport } from '../lookup/transport.js';
import { rows, testPool } from '../testing/database.js';
import { useInstallations, type Installation, type Sent } from '../testing/installation.js';
import { LOOKUP_HOST, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { startStandin } from '../testing/lookup-standin.js';
import { serverExecutor } from '../testing/source-tester.js';

/**
 * A write that waits on a lock another connection holds, for a person whose role changes while it waits, over the product's own sign-in and role policy on Postgres. The person is read again with the write's own lock
 * held, so nothing of it is kept: not the row, not its version, and no event that says it was done.
 */
const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const close of closers.reverse()) await close();
  removeLookupFolders();
});

const ANCHOR = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
const CHANGED = [409, 'CONFLICT', 'read-access-changed'];

const shapeOf = (answer: LightMyRequestResponse): unknown => {
  const { error } = answer.json() as { readonly error?: { readonly code: string; readonly details?: { readonly reason?: string } } };
  return [answer.statusCode, error?.code, error?.details?.reason];
};

const send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, headers?: Readonly<Record<string, string>>): Sent => ({ method, url, ...(payload === undefined ? {} : { payload }), ...(headers === undefined ? {} : { headers }) });

async function signedIn(options: Parameters<typeof install>[1] = {}) {
  const installation = await install('user_based', options);
  const person = await installation.signIn(installation.people.first);
  const call = async (sent: Sent): Promise<LightMyRequestResponse> => installation.call(person, sent);
  const opened = await call(send('POST', '/v1/investigations', { sourceId: 'demo', entity: ANCHOR }));
  const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation.id;
  return { installation, userId: person.userId, call, investigation };
}
type Held = Awaited<ReturnType<typeof signedIn>>;

/** Sends the request while another connection holds the row it locks, changes the person once it waits for that row, and lets the row go. */
async function changedWhileWaiting(of: Held, lock: readonly [string, readonly unknown[]], sent: Sent): Promise<LightMyRequestResponse> {
  const { database } = of.installation;
  const pool = testPool(database.ownerUrl);
  const holder = await pool.connect();
  try {
    await holder.query('BEGIN');
    expect((await holder.query(lock[0], [...lock[1]])).rowCount, 'the row is held').toBe(1);
    const answering = Promise.resolve(of.call(sent));
    await vi.waitFor(async () => expect(await rows(database.adminUrl, "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).toHaveLength(1), { timeout: 10_000 });
    await of.installation.sql("UPDATE users SET role = 'viewer' WHERE id = $1", [of.userId]);
    await holder.query('COMMIT');
    return await answering;
  } finally {
    holder.release(true);
    await pool.end();
  }
}

/** The events that say the write was done, under any of these actions. */
const done = (installation: Installation, actions: string): Promise<readonly unknown[]> => installation.sql("SELECT action, result FROM audit_events WHERE action ~ $1 AND result = 'success'", [actions]);

const investigationRow = (of: Held): readonly [string, readonly unknown[]] => ['SELECT 1 FROM investigations WHERE id = $1 FOR UPDATE', [of.investigation]];

const kept = async (of: Held) => [
  await of.installation.sql('SELECT * FROM investigations ORDER BY id'),
  await of.installation.sql('SELECT * FROM saved_views ORDER BY id'),
];

const read = async (of: Held) => investigationResponseSchema.parse((await of.call(send('GET', `/v1/investigations/${of.investigation}`))).json());

const WRITES: readonly (readonly [string, string, (of: Held) => Promise<Sent>])[] = [
  ['a rename', '^investigation\\.', async (of) => send('PUT', `/v1/investigations/${of.investigation}`, { expectedVersion: (await read(of)).investigation.version, title: 'Second title' })],
  [
    'a draft saved',
    '^investigation\\.',
    async (of) => {
      const { draft, basis } = await read(of);
      return send('PUT', `/v1/investigations/${of.investigation}/draft`, { layout: draft.layout, queryContext: draft.queryContext, notes: 'A note', ...(basis === undefined ? {} : { basis }) }, { 'if-match': `"${draft.version}"` });
    },
  ],
  ['a change of status', '^investigation\\.', async (of) => send('POST', `/v1/investigations/${of.investigation}/status`, { expectedVersion: (await read(of)).investigation.version, status: 'closed' })],
  ['a delete', '^investigation\\.', async (of) => send('DELETE', `/v1/investigations/${of.investigation}`, undefined, { 'if-match': `"${(await read(of)).investigation.version}"` })],
  [
    'a restore',
    '^investigation\\.',
    async (of) => {
      const gone = await of.call(send('DELETE', `/v1/investigations/${of.investigation}`, undefined, { 'if-match': `"${(await read(of)).investigation.version}"` }));
      expect(gone.statusCode, gone.body).toBeLessThan(300);
      const [row] = await of.installation.sql('SELECT version FROM investigations WHERE id = $1', [of.investigation]);
      return send('POST', `/v1/investigations/${of.investigation}/restore`, { expectedVersion: Number(row?.['version']) });
    },
  ],
];

describe('a change to an investigation that waits for its row while the person changes', () => {
  it.each(WRITES)('keeps nothing of %s', async (_name, actions, prepare) => {
    const of = await signedIn();
    const sent = await prepare(of);
    const before = await kept(of);
    const events = await done(of.installation, actions);
    const answer = await changedWhileWaiting(of, investigationRow(of), sent);
    expect(shapeOf(answer), answer.body).toEqual(CHANGED);
    expect(await kept(of)).toEqual(before);
    expect(await done(of.installation, actions)).toEqual(events);
  });
});

/** A run of the person as the database holds one that another copy of the application owns, so this one decides and cancels it through its row. */
async function storedRun(of: Held, state: 'running' | 'waiting'): Promise<{ readonly runId: string; readonly waitId: string }> {
  const captured = await of.call(send('POST', `/v1/investigations/${of.investigation}/evidence-packs`, { entities: [ANCHOR] }, { 'idempotency-key': `pack-${randomUUID()}` }));
  expect(captured.statusCode, captured.body).toBeLessThan(300);
  const [pack] = await of.installation.sql('SELECT policy_version FROM evidence_packs LIMIT 1');
  const plan = agentPlanResponseSchema.parse((await of.call(send('GET', '/v1/agent/plan'))).json());
  const [runId, waitId] = [randomUUID(), randomUUID()];
  await of.installation.sql(
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, pattern_list_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, owner_id, lease_until, step_summary, released, wait_id, wait_step_key, wait_started_at, wait_expires_at)
     VALUES ($1, $2, $3, 'demo', true, $4, $5, $6, $7, $8, 100, 60000, 10, 1000, 1000, now(), now() + interval '10 minutes', $9, now() + interval '10 minutes', $10::jsonb, true, $11, $12, $13, $14)`,
    [runId, of.userId, of.investigation, pack?.['policy_version'], of.installation.versions.mapping, plan.version, of.installation.versions.patterns, state, randomUUID(), JSON.stringify([{ key: 'read-selection', producesLeads: false, state: state === 'waiting' ? 'waiting' : 'running' }]), ...(state === 'waiting' ? [waitId, 'read-selection', new Date(), new Date(Date.now() + 600_000)] : [null, null, null, null])],
  );
  return { runId, waitId };
}

const runsOf = (of: Held) => of.installation.sql('SELECT id, state, cause, closing_state, cancel_requested, wait_decision FROM agent_runs ORDER BY id');
const runRow = (runId: string): readonly [string, readonly unknown[]] => ['SELECT 1 FROM agent_runs WHERE id = $1 FOR UPDATE', [runId]];

describe('a write of an agent run that waits for a row while the person changes', () => {
  it('starts no run', async () => {
    const of = await signedIn();
    const answer = await changedWhileWaiting(of, investigationRow(of), send('POST', `/v1/agent/investigations/${of.investigation}/runs`, { sourceId: 'demo', selection: [entityViewKey(ANCHOR)] }, { 'idempotency-key': `key-${randomUUID()}` }));
    expect(shapeOf(answer), answer.body).toEqual(CHANGED);
    expect(await runsOf(of)).toEqual([]);
    expect(await done(of.installation, '^agent\\.')).toEqual([]);
  });

  it('cancels no run', async () => {
    const of = await signedIn();
    const { runId } = await storedRun(of, 'running');
    const before = await runsOf(of);
    const answer = await changedWhileWaiting(of, runRow(runId), send('POST', `/v1/agent/investigations/${of.investigation}/runs/${runId}/cancel`, {}));
    expect(shapeOf(answer), answer.body).toEqual(CHANGED);
    expect(await runsOf(of)).toEqual(before);
    expect(await done(of.installation, '^agent\\.')).toEqual([]);
  });

  it('keeps no decision on a waiting step', async () => {
    const of = await signedIn();
    const { runId, waitId } = await storedRun(of, 'waiting');
    const before = await runsOf(of);
    const answer = await changedWhileWaiting(of, runRow(runId), send('POST', `/v1/agent/investigations/${of.investigation}/runs/${runId}/continuation`, { waitId, decision: 'decline' }));
    expect(shapeOf(answer), answer.body).toEqual(CHANGED);
    expect(await runsOf(of)).toEqual(before);
    expect(await done(of.installation, '^agent\\.')).toEqual([]);
  });
});

describe('the other writes that wait for a row while the person changes', () => {
  it('clears no thread', async () => {
    const of = await signedIn();
    await of.installation.sql('INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, $2, $3, now(), now())', [randomUUID(), of.investigation, of.userId]);
    const threads = async () => [await of.installation.sql('SELECT * FROM assistant_threads'), await of.installation.sql('SELECT * FROM assistant_thread_person_epochs')];
    const before = await threads();
    const answer = await changedWhileWaiting(of, investigationRow(of), send('POST', `/v1/assistant/investigations/${of.investigation}/thread/clear`, {}));
    expect(shapeOf(answer), answer.body).toEqual(CHANGED);
    expect(await threads()).toEqual(before);
    expect(await of.installation.sql("SELECT result FROM audit_events WHERE action = 'assistant.thread.cleared' AND result <> 'denied'")).toEqual([]);
  });

  it('stores no check of a source', async () => {
    const server = serverExecutor();
    const testReads = new Set([CAPABILITIES_ID, PRIVILEGES_ID, SCHEMA_TOKENS_ID, SCHEMA_INDEXES_ID, STABLE_ID_DUPLICATES_ID, DEGREE_PROBE_ID]);
    const of = await signedIn({ respond: (call) => (testReads.has(call.templateId) ? server.execute(call) : undefined) });
    const checks = () => of.installation.sql('SELECT id, checked_at FROM source_checks ORDER BY id');
    const before = await checks();
    const answer = await changedWhileWaiting(of, ['SELECT 1 FROM sources WHERE id = $1 FOR UPDATE', ['demo']], send('POST', '/v1/sources/demo/test'));
    expect(shapeOf(answer), answer.body).toEqual(CHANGED);
    expect(await checks()).toEqual(before);
  });

  it('keeps no preference', async () => {
    const of = await signedIn();
    await of.installation.sql(`INSERT INTO user_preferences (user_id, key, value) VALUES ($1, 'tour', '"completed"')`, [of.userId]);
    const answer = await changedWhileWaiting(of, ["SELECT 1 FROM user_preferences WHERE user_id = $1 AND key = 'tour' FOR UPDATE", [of.userId]], send('PUT', '/v1/me/preferences', { preferences: { tour: 'skipped' } }));
    expect(shapeOf(answer), answer.body).toEqual(CHANGED);
    expect(await of.installation.sql('SELECT value FROM user_preferences')).toEqual([{ value: 'completed' }]);
  });
});

describe('the claim of a lookup approval that waits for its row while the person changes', () => {
  async function approved() {
    const standin = await startStandin();
    closers.push(() => standin.close());
    const file = makeLookupFile(lookupFileText({ id: 'outside-one', label: 'Outside one', url: `https://${LOOKUP_HOST}:${standin.port}/v1/check`, kind: 'check', fields: [{ entityType: 'widget', property: 'widgetId', parameter: 'subject_id' }] }));
    const of = await signedIn({ env: { NEBURYX_LOOKUP_CONFIG: file }, io: { lookupTransport: createLookupTransport({ resolve: () => Promise.resolve(['127.0.0.1']), ca: standin.ca, permitAddress: (address) => address === '127.0.0.1' }) } });
    const prepared = await of.call(send('POST', '/v1/lookup/prepare', { investigationId: of.investigation, destinationId: 'outside-one', ref: { entityType: 'widget', stableId: 'W-1' } }));
    expect(prepared.statusCode, prepared.body).toBe(200);
    return { of, standin, approvalToken: (prepared.json() as { readonly approvalToken: string }).approvalToken };
  }

  it.each([
    ['a deny', '/v1/lookup/deny', CHANGED],
    ['a send', '/v1/lookup/send', [409, 'CONFLICT', 'lookup-changed']],
  ] as const)('uses up no approval at %s', async (_name, url, refusal) => {
    const { of, standin, approvalToken } = await approved();
    const approvals = () => of.installation.sql('SELECT id, status FROM lookup_approvals');
    const before = await approvals();
    const answer = await changedWhileWaiting(of, ['SELECT 1 FROM lookup_approvals WHERE actor_id = $1 FOR UPDATE', [of.userId]], send('POST', url, { approvalToken }));
    expect(shapeOf(answer), answer.body).toEqual(refusal);
    expect(await approvals()).toEqual(before);
    expect(standin.requests).toHaveLength(0);
    expect(await done(of.installation, '^lookup\\.(send|outcome|approval|unconfirmed)')).toEqual([]);
  });
});

describe('the write of the time of a saved run that waits for the row of the pattern while the person changes', () => {
  const definition = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };
  const keyed = () => ({ 'idempotency-key': `write-lock-${randomUUID()}` });

  it('keeps no time of the run and releases no result', async () => {
    const of = await signedIn();
    const saved = await of.call(send('POST', '/v1/patterns', { sourceId: 'demo', kind: 'definition', name: 'A pattern', definition }, keyed()));
    const pattern = savedPatternSchema.parse(saved.json()).id;
    const run = () => send('POST', `/v1/patterns/${pattern}/run`, { anchor: { entityType: 'widget', stableId: 'W-1' } }, keyed());
    const lastRunAt = async () => (await of.installation.sql('SELECT last_run_at FROM saved_patterns WHERE id = $1', [pattern]))[0]?.['last_run_at'];

    const first = await of.call(run());
    expect(first.statusCode, first.body).toBe(200);
    const recorded = await lastRunAt();
    expect(recorded, 'a run while nothing changed is recorded').not.toBeNull();

    const answer = await changedWhileWaiting(of, ['SELECT 1 FROM saved_patterns WHERE id = $1 FOR UPDATE', [pattern]], run());
    expect(shapeOf(answer), answer.body).toEqual(CHANGED);
    expect(await lastRunAt()).toEqual(recorded);
  });
});
