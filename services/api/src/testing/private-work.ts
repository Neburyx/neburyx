import { randomUUID } from 'node:crypto';
import {
  agentPlanResponseSchema,
  deleteInvestigationResponseSchema,
  entityViewKey,
  evidencePackCreatedSchema,
  exportSchema,
  investigationResponseSchema,
  openInvestigationResponseSchema,
  savedPatternSchema,
  saveViewResponseSchema,
  type SavedCheckedListDocument,
} from '@neburyx/contracts';
import { contentHashOf } from '@neburyx/ee-ask';
import { expect } from 'vitest';
import type { Call, Work } from './foreign-calls.js';
import type { Installation, Session } from './installation.js';

export const ANCHOR = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };

/** One person's saved work: what is live, what they deleted, and a finished run whose list they did not save. */
export interface Made extends Work {
  readonly packId: string;
  readonly unsavedRunId: string;
  readonly deletedInvestigation: { readonly id: string; readonly version: number };
}

export type CallOn = (work: Made, id: (real: string) => string) => Call;

export const EXTRA: readonly (readonly [string, CallOn])[] = [
  ['the run checked list', (work, id) => ({ method: 'GET', url: `/v1/agent/investigations/${id(work.investigationId)}/runs/${id(work.runId)}/checked-list` })],
  ['its evidence pack list', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}/evidence-packs` })],
  ['a capture of evidence', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/evidence-packs`, payload: { entities: [ANCHOR] }, headers: { 'idempotency-key': `pack-${randomUUID()}` } })],
  ['an evidence pack', (work, id) => ({ method: 'GET', url: `/v1/evidence-packs/${id(work.packId)}` })],
  ['an evidence pack download', (work, id) => ({ method: 'GET', url: `/v1/evidence-packs/${id(work.packId)}/download` })],
];

export async function succeeds(installation: Installation, session: Session, sent: Call) {
  const answer = await installation.call(session, sent);
  expect(answer.statusCode, `${sent.method} ${sent.url} ${answer.body}`).toBeLessThan(300);
  return answer;
}

/** What a run of this installation records, so that the runs put in the database below are as good as the application's own. The policy version is the one the application recorded for the pack it has just captured for the same person and source. */
async function bindingsOf(installation: Installation, person: Session, packId: string) {
  const [pack] = await installation.sql('SELECT policy_version FROM evidence_packs WHERE pack_id = $1', [packId]);
  const plan = agentPlanResponseSchema.parse((await succeeds(installation, person, { method: 'GET', url: '/v1/agent/plan' })).json());
  return { policy: String(pack?.['policy_version']), mapping: installation.versions.mapping, patterns: installation.versions.patterns, plan: plan.version };
}

type Bindings = Awaited<ReturnType<typeof bindingsOf>>;

/** A finished run of the person with one read step: what a checked list is built from, without the model a real run needs. A signed-in person is masked whatever they ask, so their runs and lists are made with the mask. */
async function finishedRun(installation: Installation, userId: string, investigationId: string, bindings: Bindings): Promise<{ readonly runId: string; readonly identity: string }> {
  const runId = randomUUID();
  const [investigation] = await installation.sql('SELECT source_identity_hash FROM investigations WHERE id = $1', [investigationId]);
  const entry = { stepId: 'step-1', stepKey: 'read-selection', tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 1, timeMs: 3 }, references: [entityViewKey(ANCHOR)] };
  await installation.sql(
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, pattern_list_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, ended_at, expires_at, owner_id, lease_until, step_summary, steps, usage_steps, completed_calls, released)
     VALUES ($1, $2, $3, 'demo', true, $4, $5, $6, $7, 'finished', 100, 60000, 10, 1000, 1000, now(), now() + interval '1 minute', now(), now() + interval '1 hour', $8, now(), $9::jsonb, $10::jsonb, 1, 1, true)`,
    [runId, userId, investigationId, bindings.policy, bindings.mapping, bindings.plan, bindings.patterns, randomUUID(), JSON.stringify([{ key: 'read-selection', producesLeads: false, state: 'done' }]), JSON.stringify([entry])],
  );
  return { runId, identity: String(investigation?.['source_identity_hash']) };
}

/** A saved list of a run, put in the database. */
async function saveList(installation: Installation, userId: string, investigationId: string, bindings: Bindings): Promise<string> {
  const { runId, identity } = await finishedRun(installation, userId, investigationId, bindings);
  const document: SavedCheckedListDocument = {
    listId: randomUUID(),
    savedBy: userId,
    savedAt: '2026-01-01T00:00:00.000Z',
    runId,
    runShortId: runId.slice(0, 8),
    sourceId: 'demo',
    bindings: { policyVersion: bindings.policy, mask: true, mappingVersion: bindings.mapping, planVersion: bindings.plan, sourceIdentity: identity },
    runState: 'finished',
    references: [entityViewKey(ANCHOR)],
    items: [{ check: { checkId: 'read-selection', version: { plan: bindings.plan }, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }] }, refs: [0] }],
  };
  await installation.sql(
    `INSERT INTO checked_lists (id, investigation_id, source_id, saved_by, run_id, policy_version, mask, mapping_version, plan_version, source_identity_hash, document, content_hash)
     VALUES ($1, $2, 'demo', $3, $4, $5, true, $6, $7, $8, $9::jsonb, $10)`,
    [document.listId, investigationId, userId, runId, bindings.policy, bindings.mapping, bindings.plan, identity, JSON.stringify(document), contentHashOf(document)],
  );
  return runId;
}

export async function madeBy(installation: Installation, person: Session, name: string): Promise<Made> {
  const made = (sent: Call) => succeeds(installation, person, sent);
  const open = async () => openInvestigationResponseSchema.parse((await made({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: ANCHOR } })).json()).investigation.id;
  const read = async (id: string) => investigationResponseSchema.parse((await made({ method: 'GET', url: `/v1/investigations/${id}` })).json());

  const deletedId = await open();
  const deleted = await read(deletedId);
  const deletedInvestigation = deleteInvestigationResponseSchema.parse((await made({ method: 'DELETE', url: `/v1/investigations/${deletedId}`, headers: { 'if-match': `"${deleted.investigation.version}"` } })).json());

  const investigationId = await open();
  const investigation = `/v1/investigations/${investigationId}`;
  const { draft } = await read(investigationId);
  const view = saveViewResponseSchema.parse((await made({ method: 'POST', url: `${investigation}/views`, payload: { name: 'A view', notes: null }, headers: { 'if-match': `"${draft.version}"` } })).json()).view;
  const exportId = exportSchema.parse((await made({ method: 'POST', url: `${investigation}/exports`, payload: { kind: 'view', format: 'json', entities: [ANCHOR] }, headers: { 'idempotency-key': `key-${randomUUID()}` } })).json()).id;
  const patternId = savedPatternSchema.parse((await made({ method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name, definition: DEFINITION } })).json()).id;
  const packId = evidencePackCreatedSchema.parse((await made({ method: 'POST', url: `${investigation}/evidence-packs`, payload: { entities: [ANCHOR] }, headers: { 'idempotency-key': `pack-${randomUUID()}` } })).json()).packId;
  const bindings = await bindingsOf(installation, person, packId);
  const runId = await saveList(installation, person.userId, investigationId, bindings);
  const unsavedRunId = (await finishedRun(installation, person.userId, investigationId, bindings)).runId;
  for (const url of [`/v1/exports/${exportId}/download`, `${investigation}/checked-list`, `/v1/evidence-packs/${packId}/download`]) await made({ method: 'GET', url });

  const now = await read(investigationId);
  return { investigationId, investigationVersion: now.investigation.version, viewId: view.id, viewVersion: view.version, exportId, patternId, packId, runId, unsavedRunId, deletedInvestigation, draft: now.draft, ...(now.basis === undefined ? {} : { basis: now.basis }) };
}
