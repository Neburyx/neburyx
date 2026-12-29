import { randomUUID } from 'node:crypto';
import { AGENT_ENABLED_VARIABLE, openInvestigationResponseSchema } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { useInstallations, type Installation } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

/** Every AI switch off, no provider key and no evidence packs: nothing here wants the extension. */
const ALL_OFF = {
  NEBURYX_ASK_API_KEY: '',
  NEBURYX_ASK_ENABLED: 'off',
  NEBURYX_SUMMARY_ENABLED: 'off',
  NEBURYX_ASSISTANT_ENABLED: 'off',
  [AGENT_ENABLED_VARIABLE]: 'off',
  NEBURYX_EVIDENCE_SIGNING_KEY_FILE: '',
  NEBURYX_EVIDENCE_STORE_DIR: '',
};

/** A record of each kind, `days` old, with one stored call where the kind keeps calls. */
async function records(installation: Installation, userId: string, investigationId: string, days: number) {
  const ids = { summary: randomUUID(), assistant: randomUUID(), agent: randomUUID() };
  for (const [kind, id] of [['summary', ids.summary], ['assistant', ids.assistant]] as const) {
    await installation.sql(`INSERT INTO ${kind}_runs (id, actor_id, investigation_id, source_id, trace_id, started_at, settings) VALUES ($1, $2, $3, 'demo', 't', now() - $4::int * interval '1 day', '{}')`, [id, userId, investigationId, days]);
    await installation.sql(`INSERT INTO ${kind}_run_calls (run_id, call_number, started_at, instructions_sha256, instructions_text, values_text) VALUES ($1, 1, now(), 'hash', 'instructions', 'a stored value')`, [id]);
  }
  // an agent run goes by its own expiry, which is set when it ends
  await installation.sql(
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, pattern_list_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, ended_at, expires_at, owner_id, lease_until, step_summary, usage_steps, completed_calls, released, close_logged)
     VALUES ($1, $2, $3, 'demo', true, 'p', 'm', 'plan', 'patterns', 'finished', 100, 60000, 10, 1000, 1000, now(), now(), now(), now() + (1 - $4::int) * interval '1 day', $5, now(), '[]', 1, 1, true, true)`,
    [ids.agent, userId, investigationId, days, randomUUID()],
  );
  return ids;
}

const held = async (installation: Installation) => {
  const ids = async (text: string) => (await installation.sql(text)).map((row) => String(row['id'])).sort();
  return {
    summary: await ids('SELECT id FROM summary_runs'),
    summaryCalls: await ids('SELECT run_id AS id FROM summary_run_calls'),
    assistant: await ids('SELECT id FROM assistant_runs'),
    assistantCalls: await ids('SELECT run_id AS id FROM assistant_run_calls'),
    agent: await ids('SELECT id FROM agent_runs'),
  };
};

describe('old run records', () => {
  it.each([
    ['every AI feature off and no provider key', ALL_OFF],
    ['no provider key', { NEBURYX_ASK_API_KEY: '' }],
    ['the assistant off', { NEBURYX_ASSISTANT_ENABLED: 'off' }],
    ['the summary off', { NEBURYX_SUMMARY_ENABLED: 'off' }],
    ['the agent off', { [AGENT_ENABLED_VARIABLE]: 'off' }],
  ])('are removed at start by their age, with their calls, and a younger record stays, with %s', async (_name, env) => {
    const installation = await install('user_based', { env, removesOldRecords: true });
    const person = await installation.signIn(installation.people.first);
    const opened = await installation.call(person, { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } } });
    const investigationId = openInvestigationResponseSchema.parse(opened.json()).investigation.id;
    const old = await records(installation, person.userId, investigationId, 31);
    const young = await records(installation, person.userId, investigationId, 0);

    await installation.restart();

    await vi.waitFor(async () => expect(await held(installation)).toEqual({ summary: [young.summary], summaryCalls: [young.summary], assistant: [young.assistant], assistantCalls: [young.assistant], agent: [young.agent] }), { timeout: 30_000 });
    expect(old.agent).not.toBe(young.agent);
    const expired = await installation.sql(`SELECT actor_role, result, detail FROM audit_events WHERE action = 'agent.run.expired'`);
    expect(expired).toHaveLength(1);
    expect(expired[0]).toMatchObject({ actor_role: 'system', result: 'success', detail: { run: { phase: 'expired', runId: old.agent, reason: 'retention' } } });
    // with everything off the extension is not loaded, and the records go all the same
    if (env === ALL_OFF) expect(installation.logged()).not.toContain('profile.extension_loaded');
    expect(installation.logged()).not.toContain('removal_failed');
  });
});
