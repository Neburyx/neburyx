import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import {
  AGENT_RESULT_STATES,
  AGENT_RUN_ENDED_STATES,
  AGENT_RUN_MAX_LEADS,
  agentCheckedListResponseSchema,
  agentRunContinuationResponseSchema,
  agentRunResultResponseSchema,
  agentRunStatusResponseSchema,
  entityViewKey,
  openInvestigationResponseSchema,
  type AgentCheckedListResponse,
  type AgentRunResultResponse,
  type AgentRunStatusResponse,
} from '@neburyx/contracts';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chooseStarts,
  containerUrl,
  logStrings,
  modelCallSignals,
  searchableValues,
  startsOf,
  stringsOf,
  valuesFound,
  type AuditRowOf,
  type ChosenStarts,
  type StartCandidate,
  type StartEnd,
} from '../testing/agent-image-check.js';
import { docker } from './docker.js';

const MAX_STARTS = 50;
const RUN_DEADLINE_MS = 240_000;
const POLL_MS = 500;
const AUDIT_ROWS_MAX = 20_000;
const PROVIDER_IN_LOG = /anthropic|openai|model\.call|provider/iu;

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

/** The connection string of the application database, read from a file named by path and never printed. */
function databaseUrlFrom(path: string): string {
  const line = readFileSync(path, 'utf8')
    .split('\n')
    .find((entry) => entry.startsWith('DATABASE_URL='));
  if (line === undefined) throw new Error('the database file names no DATABASE_URL');
  return line.slice('DATABASE_URL='.length).trim();
}

interface Wait {
  readonly stepKey: string;
  readonly decision: 'confirm' | 'decline';
  readonly maxReads?: number;
  readonly readsLeft?: number;
}

interface Run {
  readonly ordinal: number;
  readonly end: StartEnd;
  readonly openStatus: number;
  readonly investigationId?: string;
  readonly startStatus?: number;
  readonly runId?: string;
  readonly ended?: boolean;
  readonly status?: AgentRunStatusResponse;
  readonly result?: AgentRunResultResponse;
  readonly checkedList?: AgentCheckedListResponse;
  readonly waits: readonly Wait[];
}

const container = process.env['NEBURYX_AGENT_IMAGE_CONTAINER'] ?? '';
let url = '';
let sourceId = '';
let entityType = '';
let createdFile = '';
let recordFile = '';
let databaseUrl = '';
let sittingStart = new Date();
const created: string[] = [];
const sourceValues = new Map<string, readonly string[]>();
const runs: Run[] = [];
let waitsSeen = 0;
let chosen: ChosenStarts = { ends: [] };
let auditRows: readonly (AuditRowOf & { readonly investigationId: string | null; readonly resourceRef: string | null })[] = [];

async function call(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ readonly status: number; readonly json: unknown; readonly etag: string | null }> {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, json: text === '' ? null : (JSON.parse(text) as unknown), etag: response.headers.get('etag') };
}

async function runTo(investigationId: string, runId: string): Promise<{ readonly ended: boolean; readonly status: AgentRunStatusResponse; readonly waits: readonly Wait[] }> {
  const base = `/v1/agent/investigations/${investigationId}/runs/${runId}`;
  const waits: Wait[] = [];
  const deadline = Date.now() + RUN_DEADLINE_MS;
  for (;;) {
    const status = agentRunStatusResponseSchema.parse((await call('GET', base)).json);
    if ((AGENT_RUN_ENDED_STATES as readonly string[]).includes(status.state)) return { ended: true, status, waits };
    if (Date.now() > deadline) return { ended: false, status, waits };
    if (status.state === 'waiting') {
      const described = await call('GET', `${base}/continuation`);
      if (described.status === 200) {
        const wait = agentRunContinuationResponseSchema.parse(described.json);
        if (!wait.decided) {
          const decision = waitsSeen === 0 ? 'confirm' : 'decline';
          const answer = await call('POST', `${base}/continuation`, { waitId: wait.waitId, decision });
          expect(answer.status, `the ${decision} of a wait`).toBe(202);
          waitsSeen += 1;
          waits.push({ stepKey: wait.stepKey, decision, ...(wait.cost === undefined ? {} : { maxReads: wait.cost.reads }), ...(wait.readsLeft === undefined ? {} : { readsLeft: wait.readsLeft }) });
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function judge(start: StartCandidate): Promise<StartEnd> {
  const ordinal = start.position + 1;
  const opened = await call('POST', '/v1/investigations', { sourceId, entity: { sourceId, entityType, stableId: start.stableId } });
  const answer = openInvestigationResponseSchema.safeParse(opened.json);
  if (opened.status !== 201 || !answer.success || !answer.data.created || !('entity' in answer.data)) {
    runs.push({ ordinal, end: 'skipped', openStatus: opened.status, waits: [] });
    return 'skipped';
  }
  const investigationId = answer.data.investigation.id;
  created.push(investigationId);
  appendFileSync(createdFile, `${investigationId}\n`);
  sourceValues.set(investigationId, searchableValues(answer.data.entity.properties, start.stableId));
  const started = await call(
    'POST',
    `/v1/agent/investigations/${investigationId}/runs`,
    { sourceId, selection: [entityViewKey({ sourceId, entityType, stableId: start.stableId })] },
    { 'idempotency-key': `image-check-${randomUUID()}` },
  );
  const runId = z.object({ runId: z.uuid() }).safeParse(started.json);
  if (started.status !== 200 || !runId.success) {
    runs.push({ ordinal, end: 'failed', openStatus: opened.status, investigationId, startStatus: started.status, waits: [] });
    return 'failed';
  }
  const { ended, status, waits } = await runTo(investigationId, runId.data.runId);
  const base = `/v1/agent/investigations/${investigationId}/runs/${runId.data.runId}`;
  const hasResult = (AGENT_RESULT_STATES as readonly string[]).includes(status.state);
  const result = hasResult ? agentRunResultResponseSchema.parse((await call('GET', `${base}/result`)).json) : undefined;
  const checkedList = ended ? agentCheckedListResponseSchema.parse((await call('GET', `${base}/checked-list`)).json) : undefined;
  const end: StartEnd = ended && (AGENT_RUN_ENDED_STATES as readonly string[]).includes(status.state) ? (status.state as StartEnd) : 'failed';
  runs.push({
    ordinal,
    end,
    openStatus: opened.status,
    investigationId,
    startStatus: started.status,
    runId: runId.data.runId,
    ended,
    status,
    ...(result === undefined ? {} : { result }),
    ...(checkedList === undefined ? {} : { checkedList }),
    waits,
  });
  return end;
}

const runOf = (start: StartCandidate | undefined): Run | undefined => runs.find((run) => start !== undefined && run.ordinal === start.position + 1);
const startedRuns = (): readonly Run[] => runs.filter((run) => run.runId !== undefined);
const withoutTrace = (json: unknown): unknown => JSON.parse(JSON.stringify(json, (key: string, value: unknown) => (key === 'traceId' ? undefined : value))) as unknown;

beforeAll(async () => {
  url = await containerUrl(container);
  entityType = required('NEBURYX_AGENT_IMAGE_START_TYPE');
  createdFile = required('NEBURYX_AGENT_IMAGE_CREATED');
  recordFile = required('NEBURYX_AGENT_IMAGE_RECORD');
  databaseUrl = databaseUrlFrom(required('NEBURYX_AGENT_IMAGE_DATABASE_ENV'));
  const starts = startsOf(readFileSync(required('NEBURYX_AGENT_IMAGE_STARTS'), 'utf8'));
  const me = z.object({ principal: z.object({ id: z.uuid() }), sources: z.array(z.object({ sourceId: z.string() })).length(1) }).parse((await call('GET', '/v1/me')).json);
  sourceId = me.sources[0]?.sourceId ?? '';
  sittingStart = new Date(Date.now() - 1000);
  chosen = await chooseStarts(starts, judge, MAX_STARTS);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const found = await client.query<{ action: string; detail: unknown; investigation_id: string | null; resource_ref: string | null }>(
      'SELECT action, detail, investigation_id::text, resource_ref FROM audit_events WHERE investigation_id = ANY($1::uuid[]) ORDER BY at LIMIT $2',
      [created, AUDIT_ROWS_MAX],
    );
    await client.query('COMMIT');
    auditRows = found.rows.map((row) => ({ action: row.action, detail: row.detail, investigationId: row.investigation_id, resourceRef: row.resource_ref }));
  } finally {
    await client.end();
  }
});

afterAll(async () => {
  let removed = 0;
  for (const id of created) {
    const read = await call('GET', `/v1/investigations/${id}`);
    if (read.status !== 200 || read.etag === null) continue;
    const deleted = await call('DELETE', `/v1/investigations/${id}`, undefined, { 'if-match': read.etag });
    if (deleted.status === 200) removed += 1;
  }
  if (recordFile === '') return;
  writeFileSync(
    recordFile,
    `${JSON.stringify(
      {
        sittingStart: sittingStart.toISOString(),
        startsJudged: chosen.ends.length,
        ends: chosen.ends,
        runsStarted: startedRuns().length,
        investigationsOpened: created.length,
        investigationsRemoved: removed,
        positive: runOf(chosen.positive)?.ordinal ?? null,
        empty: runOf(chosen.empty)?.ordinal ?? null,
        waits: runs.flatMap((run) => run.waits.map((wait) => ({ ordinal: run.ordinal, ...wait }))),
        auditRows: auditRows.length,
        modelCallSignals: modelCallSignals(auditRows),
        runs: runs.map((run) => ({
          ordinal: run.ordinal,
          end: run.end,
          openStatus: run.openStatus,
          startStatus: run.startStatus ?? null,
          investigationId: run.investigationId ?? null,
          runId: run.runId ?? null,
          state: run.status?.state ?? null,
          cause: run.status?.cause ?? null,
          usage: run.status?.usage ?? null,
          leads: run.result?.leads.length ?? null,
          leadCounts: run.result?.leads.map((lead) => lead.count) ?? null,
          checks: run.checkedList?.counts ?? null,
          resultReads: run.result?.usage.reads ?? null,
        })),
      },
      null,
      2,
    )}\n`,
  );
}, 600_000);

describe('the built image runs the fixed plan headless', () => {
  it('starts every run it asked for and sees each one end within its deadline', () => {
    expect(startedRuns().length).toBeGreaterThan(0);
    expect(runs.filter((run) => run.investigationId !== undefined && run.startStatus !== 200).map((run) => run.startStatus)).toEqual([]);
    expect(
      startedRuns()
        .filter((run) => run.ended !== true)
        .map((run) => run.status?.state),
    ).toEqual([]);
  });

  it('makes no model call: the run records count none, the audit holds no event of the family and the log names no provider', async () => {
    expect(startedRuns().map((run) => run.status?.usage.modelCalls)).toEqual(startedRuns().map(() => 0));
    expect(auditRows.length).toBeGreaterThan(0);
    expect(auditRows.length).toBeLessThan(AUDIT_ROWS_MAX);
    expect(modelCallSignals(auditRows)).toEqual([]);
    const logs = await docker(['logs', '--since', sittingStart.toISOString(), container]);
    expect(PROVIDER_IN_LOG.test(`${logs.stdout}${logs.stderr}`)).toBe(false);
  });

  it('finds a start whose run ends finished, judged by its end alone', () => {
    expect(chosen.positive, `no run of the first ${chosen.ends.length} starts ended finished`).toBeDefined();
  });

  it('gives the finished run ranked, cited leads with reasons and labelled counts, and a checked list whose states hold', () => {
    const run = runOf(chosen.positive);
    const result = run?.result;
    const list = run?.checkedList;
    expect(result?.state).toBe('finished');
    expect(result?.leads.length).toBeGreaterThan(0);
    expect(result?.leads.length).toBeLessThanOrEqual(AGENT_RUN_MAX_LEADS);
    expect(result?.leads.map((lead) => lead.rank)).toEqual(result?.leads.map((_, index) => index + 1));
    for (const lead of result?.leads ?? []) expect(lead.references.length).toBeGreaterThan(0);
    expect(list?.runState).toBe('finished');
    const stepState = new Map((result?.steps ?? []).map((step) => [step.key, step.state]));
    const notCompleted = new Set(['not run', 'failed', 'refused', 'stopped']);
    for (const item of list?.items ?? []) {
      const state = stepState.get(item.checkId.split(':')[0] ?? '');
      if (state !== undefined && notCompleted.has(state)) expect(item.state, item.checkId).not.toBe('completed');
      if (item.state === 'not-run') expect(item.reason, item.checkId).toBeDefined();
    }
  });

  it('confirms a heavy step and declines the next, within the reads of the plan, or records that no step waited', () => {
    const waited = runs.filter((run) => run.waits.length > 0);
    for (const run of waited) expect(run.result === undefined || (run.result.usage.reads.used ?? Number.POSITIVE_INFINITY) <= run.result.usage.reads.limit).toBe(true);
    const declined = waited.find((run) => run.waits.some((wait) => wait.decision === 'decline'));
    if (declined?.checkedList !== undefined) {
      const keys = new Set(declined.waits.filter((wait) => wait.decision === 'decline').map((wait) => wait.stepKey));
      expect(declined.checkedList.items.some((item) => keys.has(item.checkId.split(':')[0] ?? '') && item.state === 'not-run' && item.reason === 'declined')).toBe(true);
    }
    expect(waitsSeen).toBe(runs.flatMap((run) => run.waits).length);
  });

  it('finds a start whose run ends found-nothing, and shows what was checked', () => {
    expect(chosen.empty, `no run of the first ${chosen.ends.length} starts ended found-nothing`).toBeDefined();
    const run = runOf(chosen.empty);
    expect(run?.result?.state).toBe('found-nothing');
    expect(run?.result?.leads).toEqual([]);
    expect(run?.result?.steps.length).toBeGreaterThan(0);
    expect(run?.checkedList?.runState).toBe('found-nothing');
    expect(run?.checkedList?.items.length).toBeGreaterThan(0);
    for (const item of run?.checkedList?.items ?? []) if (item.state === 'not-run') expect(item.reason, item.checkId).toBeDefined();
  });

  it('answers the one identical not-found for an unknown run and for a run looked up under another investigation', async () => {
    const run = runOf(chosen.positive);
    const other = created.find((id) => id !== run?.investigationId);
    expect(run?.runId).toBeDefined();
    expect(other).toBeDefined();
    for (const suffix of ['', '/result', '/checked-list']) {
      const unknown = await call('GET', `/v1/agent/investigations/${run?.investigationId}/runs/${randomUUID()}${suffix}`);
      const elsewhere = await call('GET', `/v1/agent/investigations/${other}/runs/${run?.runId}${suffix}`);
      expect([unknown.status, elsewhere.status], suffix).toEqual([404, 404]);
      expect(withoutTrace(elsewhere.json), suffix).toEqual(withoutTrace(unknown.json));
    }
  });

  it('labels every count and carries no value of the source in the audit, the step records or the log', async () => {
    for (const run of startedRuns()) {
      for (const lead of run.result?.leads ?? []) expect(['exact', 'estimated', 'lowerBound', 'unknown']).toContain(lead.count.quality);
      const values = sourceValues.get(run.investigationId ?? '') ?? [];
      const ownAudit = stringsOf(auditRows.filter((row) => row.investigationId === run.investigationId));
      const steps = stringsOf([run.status, run.result?.steps, run.result?.patterns]);
      expect(valuesFound(values, ownAudit), `audit of run ${run.ordinal}`).toBe(0);
      expect(valuesFound(values, steps), `steps of run ${run.ordinal}`).toBe(0);
    }
    const logs = await docker(['logs', '--since', sittingStart.toISOString(), container]);
    expect(valuesFound([...sourceValues.values()].flat(), logStrings(`${logs.stdout}${logs.stderr}`))).toBe(0);
  });
});
