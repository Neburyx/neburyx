import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentRunStartResponseSchema, agentRunStatusResponseSchema, deleteInvestigationResponseSchema, entityViewKey, errorResponseSchema, exportSchema, investigationResponseSchema, lookupPrepareResponseSchema, namedViewSchema, readyResponseSchema, savedPatternSchema, summaryResponseSchema } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { CLASSIFY_ONE, DONE, ROUTE_TO_W1 } from '../../../services/api/src/testing/ai-delivery-paths.js';
import { startModelStub } from '../../../services/api/src/testing/ai-delivery-rig.js';
import { makeAskFolder, removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import { MARKER, marked } from '../../../services/api/src/testing/audit-markers.js';
import { rows } from '../../../services/api/src/testing/database.js';
import type { Installation, Mode, Sent, Session } from '../../../services/api/src/testing/installation.js';
import { destinationOf, LOOKUP_HOST, lookupFileText, makeLookupFile, removeLookupFolders } from '../../../services/api/src/testing/lookup.js';
import { WHERE_A_TYPE_IS_HIDDEN } from './hidden-types.js';
import { expectNothingMarked } from './marked-events.js';
import { MARKED_PROPERTY, useMarkedInstallations } from './marked-installations.js';
import { MODEL_CALL_READS, ROUTE_CASES } from './privileged.js';
import { countOfEvents, refuseEveryAppend, refuseEvents, type Restore } from './refusing.js';
import type { Answer } from './route-calls.js';
import { serverAnswers } from './source-server.js';
import { ANCHOR, ifMatch, newKey, ok, openInvestigation, post, saveView, succeeded, versionsOf, type World } from './work.js';

const sent = vi.hoisted(() => ({ lookups: 0 }));
// nothing leaves the machine: a send is counted where the request to the destination would be made
vi.mock(import('../../../services/api/src/lookup/transport.js'), async (original) => ({
  ...(await original()),
  createLookupTransport: () => ({
    send: () => {
      sent.lookups += 1;
      return Promise.resolve({ status: 'unavailable', code: 'connect-failed' });
    },
  }),
}));

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const INTENTS = { widgetById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'widget', stableId: '$id' } } } };
const SUMMARY = JSON.stringify({ sentences: [{ text: 'One widget is listed.', cites: ['n1'] }] });
const DEFINITION_OF_DESTINATION = destinationOf({
  id: 'outside',
  url: `https://${LOOKUP_HOST}/v1/${marked('check')}`,
  fields: [
    { entityType: 'widget', property: 'widgetId', parameter: 'subject_id' },
    { entityType: 'widget', property: 'remark', parameter: 'subject_remark' },
  ],
});
const QUESTION = `Show widget W-1 ${MARKER}`;
const MESSAGE = `Which widgets are shown ${MARKER}?`;
// a sentence with a word of its own cannot be copied into the notes, so the case that copies one uses the plain summary
const MARKED_SUMMARY = JSON.stringify({ sentences: [{ text: `One widget is listed ${MARKER}.`, cites: ['n1'] }] });

const folder = mkdtempSync(join(tmpdir(), 'audit-privileged-'));
/** A reply the answer check keeps over this installation's data: it says no more than the read of the widget holds. */
const ANSWER_OF_THE_READ = JSON.stringify({ sentences: [{ text: `Widget W-1 is listed ${MARKER}.`, cites: ['r1'] }] });

let stub: Awaited<ReturnType<typeof startModelStub>>;
let env: Readonly<Record<string, string>>;

beforeAll(async () => {
  stub = await startModelStub();
  const tokenKey = join(folder, 'token.key');
  writeFileSync(tokenKey, `${'7'.repeat(64)}\n`);
  chmodSync(tokenKey, 0o600);
  env = {
    NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS),
    NEBURYX_ASK_MAX_RETRIES: '0',
    NEBURYX_SUMMARY_TOKEN_KEY_FILE: tokenKey,
    NEBURYX_LOOKUP_CONFIG: makeLookupFile(lookupFileText(DEFINITION_OF_DESTINATION)),
  };
});

afterAll(async () => {
  await stub.close();
  rmSync(folder, { recursive: true, force: true });
  removeAskFolders();
  removeLookupFolders();
});

/** One action of a case: what has to be stored before it takes effect, and how the route is called. */
interface Step {
  readonly events: readonly string[];
  /** Makes what the call needs, before the database starts to refuse. */
  readonly arm?: () => Promise<void>;
  readonly send: () => Promise<Answer>;
  /** How a refused call has to answer; that the action could not be recorded, unless a route says otherwise. */
  readonly refused?: (answer: Answer) => void;
  /** The tables a refused call may leave a trace in, none of which is the change. */
  readonly may?: readonly string[];
  /** What else has to hold after a refused call. */
  readonly left?: (refused: Refusal) => Promise<void>;
  readonly done?: (answer: Answer) => void;
  /** False where the action keeps nothing that would show in a table or a file. */
  readonly changes?: false;
  /** The model calls of one send, refused or not: how many, text of the scripted reply that no refused answer may hold, and that a stored one keeps it. */
  readonly model?: { readonly calls: number; readonly said: string; readonly kept: () => Promise<void> };
}
type Refusal = 'every append' | 'its own event';

interface Case {
  readonly mode?: Mode;
  readonly answers?: (call: ExecuteCall) => ExecuteOutcome | undefined;
  /** The route writes its event only for a person something is hidden from. */
  readonly hidden?: boolean;
  readonly steps: (world: World) => Promise<readonly Step[]>;
}

const unrecorded = (answer: Answer): void => {
  expect(answer.statusCode, answer.body).toBe(503);
  expect(errorResponseSchema.parse(answer.json()).error.code).toBe('AUDIT_UNAVAILABLE');
};

const startRun = async (world: World, id: string): Promise<string> => agentRunStartResponseSchema.parse((await ok(world, post(`/v1/agent/investigations/${id}/runs`, { sourceId: 'demo', selection: [entityViewKey(ANCHOR)] }, newKey()))).json()).runId;

async function finishedRun(world: World, id: string): Promise<string> {
  const runId = await startRun(world, id);
  await vi.waitFor(async () => expect(agentRunStatusResponseSchema.parse((await ok(world, { method: 'GET', url: `/v1/agent/investigations/${id}/runs/${runId}` })).json()).state).toMatch(/^(finished|found-nothing)$/u), { timeout: 20_000, interval: 50 });
  return runId;
}

/** A copy of a finished run of the person, put back in the wait for a decision, with a lease that says its owner is alive. */
async function waitingRun(world: World, finished: string): Promise<{ readonly runId: string; readonly waitId: string }> {
  const runId = randomUUID();
  const waitId = randomUUID();
  await rows(
    world.app.database.ownerUrl,
    `INSERT INTO agent_runs SELECT (jsonb_populate_record(NULL::agent_runs, to_jsonb(r) || jsonb_build_object(
       'id', $2::uuid, 'state', 'waiting', 'released', true, 'ended_at', NULL, 'owner_id', $3::uuid,
       'lease_until', now() + interval '1 hour', 'deadline_at', now() + interval '1 hour', 'expires_at', now() + interval '2 hours',
       'wait_id', $4::uuid, 'wait_step_key', 'look', 'wait_tool', 'pack_pattern_0', 'wait_position', 0, 'wait_max_reads', 4, 'wait_reads_left', 30,
       'wait_started_at', now(), 'wait_expires_at', now() + interval '10 minutes'))).* FROM agent_runs r WHERE r.id = $1`,
    [finished, runId, randomUUID(), waitId],
  );
  return { runId, waitId };
}

const CASES: Readonly<Record<keyof typeof ROUTE_CASES | (typeof MODEL_CALL_READS)[number], Case>> = {
  'POST /v1/ask': {
    steps: async (world) => [
      {
        events: ['ask.question'],
        arm: async () => stub.script(CLASSIFY_ONE),
        send: () => world.app.call(world.session, post('/v1/ask', { sourceId: 'demo', question: QUESTION })),
        left: async () => expect(await world.app.sql('SELECT id FROM ask_runs')).toEqual([]),
        model: { calls: 1, said: 'widgetById', kept: async () => expect(await world.app.sql('SELECT id FROM ask_runs')).toHaveLength(1) },
        done: (answer) => {
          succeeded(answer);
          expect(answer.json()).toMatchObject({ answered: { intent: 'widgetById' } });
        },
        changes: false,
      },
    ],
  },

  'POST /v1/summary': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      return [
        {
          events: ['ai.case-summary'],
          arm: async () => stub.script(MARKED_SUMMARY),
          send: () => world.app.call(world.session, post('/v1/summary', { investigationId: id, sourceId: 'demo', entities: [ANCHOR] }, newKey())),
          // the record of the model call is kept for a summary that could not be recorded, without the reply
          may: ['public.summary_runs', 'public.summary_run_calls', 'public.summary_run_removals'],
          left: async () => expect(await world.app.sql('SELECT run_id FROM summary_run_calls WHERE reply_text IS NOT NULL')).toEqual([]),
          model: {
            calls: 1,
            said: 'One widget is listed',
            kept: async () => expect(await world.app.sql('SELECT reply_text FROM summary_run_calls WHERE reply_text IS NOT NULL')).toEqual([{ reply_text: MARKED_SUMMARY }]),
          },
          done: (answer) => expect(summaryResponseSchema.parse(answer.json()).status).toBe('ok'),
          changes: false,
        },
      ];
    },
  },

  'GET /v1/auth/oidc/callback': {
    mode: 'sso',
    steps: async ({ app }) => {
      let present: (() => Promise<Answer>) | undefined;
      const signedIn = (answer: Answer) => [answer.headers['set-cookie']].flat().some((line) => typeof line === 'string' && line.includes('nbx_session='));
      return [
        {
          events: ['auth.signin'],
          arm: async () => void (present = (await app.returnedFromProvider('sam.several')).present),
          send: () => {
            if (present === undefined) throw new Error('the sign-in was not started');
            return present();
          },
          refused: (answer) => {
            expect(answer.statusCode, answer.body).toBeGreaterThanOrEqual(300);
            expect(signedIn(answer)).toBe(false);
          },
          done: (answer) => expect(signedIn(answer), String(answer.headers['location'])).toBe(true),
        },
      ];
    },
  },

  'PUT /v1/admin/settings/:key': {
    steps: async (world) => {
      await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
      return [{ events: ['admin.settings.update'], send: () => world.app.call(world.session, { method: 'PUT', url: '/v1/admin/settings/features.ask', payload: { value: false, expectedVersion: 1 } }), done: (answer) => expect(answer.json()).toMatchObject({ on: false, version: 2 }) }];
    },
  },

  'POST /v1/admin/ai-data/connection-test': {
    steps: async (world) => {
      await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
      const send = () => (stub.script('OK', 'OK'), world.app.call(world.session, { method: 'POST', url: '/v1/admin/ai-data/connection-test' }));
      return [{ events: ['ai.connection.test_attempted'], send, done: (answer) => expect(answer.json()).toMatchObject({ testedAt: expect.any(String) }), changes: false }];
    },
  },

  'PUT /v1/admin/policies/limits': {
    steps: async (world) => {
      await world.app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.session.userId]);
      return [{ events: ['admin.limits.update'], send: () => world.app.call(world.session, { method: 'PUT', url: '/v1/admin/policies/limits', payload: { sourceId: 'demo', limits: { maxHops: 2 }, expectedVersion: 0 } }), done: (answer) => expect(answer.json()).toMatchObject({ version: 1 }) }];
    },
  },

  'DELETE /v1/investigations/:id': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      let version = 0;
      return [{ events: ['investigation.delete'], arm: async () => void (version = (await versionsOf(world, id)).investigation), send: () => world.app.call(world.session, { method: 'DELETE', url: `/v1/investigations/${id}`, headers: ifMatch(version) }) }];
    },
  },

  'PUT /v1/investigations/:id': {
    hidden: true,
    steps: async (world) => {
      const id = await openInvestigation(world);
      let version = 0;
      return [{ events: ['graph.read_refs'], arm: async () => void (version = (await versionsOf(world, id)).investigation), send: () => world.app.call(world.session, { method: 'PUT', url: `/v1/investigations/${id}`, payload: { title: marked('a new title'), expectedVersion: version } }) }];
    },
  },

  'PUT /v1/investigations/:id/draft': {
    hidden: true,
    steps: async (world) => {
      const id = await openInvestigation(world);
      const read = async () => investigationResponseSchema.parse((await ok(world, { method: 'GET', url: `/v1/investigations/${id}` })).json());
      let found = await read();
      return [{ events: ['graph.read_refs'], arm: async () => void (found = await read()), send: () => world.app.call(world.session, { method: 'PUT', url: `/v1/investigations/${id}/draft`, headers: ifMatch(found.draft.version), payload: { layout: found.draft.layout, queryContext: found.draft.queryContext, notes: marked('draft notes'), basis: found.basis } }) }];
    },
  },

  'POST /v1/investigations/:id/status': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      let version = 0;
      const step = (status: 'closed' | 'archived' | 'open', event: string): Step => ({
        events: [event],
        arm: async () => void (version = (await versionsOf(world, id)).investigation),
        send: () => world.app.call(world.session, post(`/v1/investigations/${id}/status`, { status, expectedVersion: version })),
      });
      return [step('closed', 'investigation.close'), step('archived', 'investigation.archive'), step('open', 'investigation.reopen')];
    },
  },

  'POST /v1/investigations/:id/restore': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      const { investigation } = await versionsOf(world, id);
      const deleted = deleteInvestigationResponseSchema.parse((await ok(world, { method: 'DELETE', url: `/v1/investigations/${id}`, headers: ifMatch(investigation) })).json());
      return [{ events: ['investigation.restore'], send: () => world.app.call(world.session, post(`/v1/investigations/${id}/restore`, { expectedVersion: deleted.version })) }];
    },
  },

  'POST /v1/investigations/:id/exports': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      return [
        {
          events: ['export.create'],
          send: () => world.app.call(world.session, post(`/v1/investigations/${id}/exports`, { kind: 'view', format: 'json', entities: [ANCHOR] }, newKey())),
          may: ['public.exports'],
          left: async () => expect(await world.app.sql(`SELECT status FROM exports WHERE status NOT IN ('failed')`)).toEqual([]),
        },
        // a picture is made by the browser, so the answer is the header alone and nothing is stored
        {
          events: ['export.create'],
          send: () => world.app.call(world.session, post(`/v1/investigations/${id}/exports`, { kind: 'view', format: 'png', entities: [ANCHOR] }, newKey())),
          changes: false,
        },
      ];
    },
  },

  'GET /v1/exports/:id/download': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      const made = exportSchema.parse((await ok(world, post(`/v1/investigations/${id}/exports`, { kind: 'view', format: 'json', entities: [ANCHOR] }, newKey()))).json());
      return [
        {
          events: ['export.download'],
          send: () => world.app.call(world.session, { method: 'GET', url: `/v1/exports/${made.id}/download` }),
          refused: (answer) => {
            unrecorded(answer);
            expect(answer.body).not.toContain('W-1');
          },
          changes: false,
          done: (answer) => {
            succeeded(answer);
            expect(answer.body).toContain('W-1');
          },
        },
      ];
    },
  },

  'POST /v1/investigations/:id/evidence-packs': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      return [
        {
          events: ['evidence.pack.create'],
          send: () => world.app.call(world.session, post(`/v1/investigations/${id}/evidence-packs`, { entities: [ANCHOR] }, newKey())),
          left: async () => expect(await world.app.sql('SELECT pack_id FROM evidence_packs')).toEqual([]),
        },
      ];
    },
  },

  'POST /v1/investigations/:id/checked-lists': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      const runId = await finishedRun(world, id);
      return [{ events: ['checked-list.save'], send: () => world.app.call(world.session, post(`/v1/investigations/${id}/checked-lists`, { runId })) }];
    },
  },

  'POST /v1/investigations': {
    steps: async (world) => [{ events: ['entity.load'], send: () => world.app.call(world.session, post('/v1/investigations', { sourceId: 'demo', entity: ANCHOR })) }],
  },

  'POST /v1/sources/:id/test': {
    answers: serverAnswers('constrained'),
    steps: async (world) => [{ events: ['source.capabilities'], send: () => world.app.call(world.session, { method: 'POST', url: '/v1/sources/demo/test' }) }],
  },

  'POST /v1/lookup/send': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      let approvalToken = '';
      return [
        {
          events: ['lookup.send'],
          arm: async () => {
            sent.lookups = 0;
            const prepared = lookupPrepareResponseSchema.parse((await ok(world, post('/v1/lookup/prepare', { investigationId: id, destinationId: 'outside', ref: { entityType: ANCHOR.entityType, stableId: ANCHOR.stableId } }))).json());
            // the marked property is what would be sent out
            expect(prepared.payload.map((field) => field.value)).toContain(MARKED_PROPERTY);
            approvalToken = prepared.approvalToken;
          },
          send: () => world.app.call(world.session, post('/v1/lookup/send', { approvalToken })),
          // the approval is used up before the send is recorded: the person has to look and approve again
          may: ['public.lookup_approvals'],
          left: async (refused) => {
            expect(sent.lookups).toBe(0);
            const [approval] = await world.app.sql('SELECT status FROM lookup_approvals ORDER BY created_at DESC LIMIT 1');
            expect(approval?.['status']).toBe(refused === 'its own event' ? 'used' : 'waiting');
          },
          changes: false,
          done: (answer) => {
            succeeded(answer);
            expect(sent.lookups).toBe(1);
          },
        },
      ];
    },
  },

  'POST /v1/agent/investigations/:id/runs': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      return [
        {
          events: ['agent.run.started'],
          send: () => world.app.call(world.session, post(`/v1/agent/investigations/${id}/runs`, { sourceId: 'demo', selection: [entityViewKey(ANCHOR)] }, newKey())),
          // a run that could not be recorded is removed, and the removal leaves its mark
          may: ['public.agent_run_tombstones'],
          left: async () => expect(await world.app.sql('SELECT state FROM agent_runs')).toEqual([]),
        },
      ];
    },
  },

  'POST /v1/agent/investigations/:id/runs/:runId/continuation': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      const waiting = await waitingRun(world, await finishedRun(world, id));
      return [{ events: ['agent.run.decision'], send: () => world.app.call(world.session, post(`/v1/agent/investigations/${id}/runs/${waiting.runId}/continuation`, { waitId: waiting.waitId, decision: 'decline' })) }];
    },
  },

  'POST /v1/investigations/:id/views/:viewId/restore': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      const view = await saveView(world, id);
      let version = 0;
      return [{ events: ['investigation.view.restore'], arm: async () => void (version = (await versionsOf(world, id)).draft), send: () => world.app.call(world.session, { method: 'POST', url: `/v1/investigations/${id}/views/${view.id}/restore`, headers: ifMatch(version) }) }];
    },
  },

  'POST /v1/investigations/:id/draft/ai-notes': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      let summaryToken = '';
      let version = 0;
      return [
        {
          events: ['ai.case-summary.copy_attempted'],
          arm: async () => {
            stub.script(SUMMARY);
            const drafted = summaryResponseSchema.parse((await ok(world, post('/v1/summary', { investigationId: id, sourceId: 'demo', entities: [ANCHOR] }, newKey()))).json());
            if (drafted.status !== 'ok') throw new Error(`the summary was not drafted: ${drafted.status}`);
            summaryToken = drafted.summaryToken;
            version = (await versionsOf(world, id)).draft;
          },
          send: () => world.app.call(world.session, post(`/v1/investigations/${id}/draft/ai-notes`, { summaryToken, version })),
        },
      ];
    },
  },

  'POST /v1/assistant/turns': {
    steps: async (world) => {
      const id = await openInvestigation(world);
      return [
        {
          events: ['assistant.turn.closed'],
          arm: async () => stub.script(ROUTE_TO_W1, DONE, ANSWER_OF_THE_READ),
          send: () => world.app.call(world.session, post('/v1/assistant/turns', { sourceId: 'demo', investigationId: id, message: MESSAGE, viewElementKeys: [] })),
          done: (answer) => {
            succeeded(answer);
            expect(answer.json(), answer.body).toMatchObject({ status: 'answered', route: 'ask' });
          },
          // the record of the model calls is kept for a turn that could not be recorded, without the reply
          may: ['public.assistant_runs', 'public.assistant_run_calls'],
          model: {
            calls: 3,
            said: 'Widget W-1 is listed',
            kept: async () => expect(await world.app.sql('SELECT reply_text FROM assistant_run_calls WHERE reply_text IS NOT NULL')).toContainEqual({ reply_text: expect.stringContaining('Widget W-1 is listed') }),
          },
          left: async () => {
            expect(await world.app.sql('SELECT id FROM assistant_threads')).toEqual([]);
            expect(await world.app.sql('SELECT id FROM assistant_turns')).toEqual([]);
            expect(await world.app.sql('SELECT run_id FROM assistant_run_calls WHERE reply_text IS NOT NULL')).toEqual([]);
          },
        },
      ];
    },
  },
};

/** Every table but the trail, and every file the application keeps. */
async function stored(app: Installation) {
  return { tables: await app.tableContents(), files: app.files() };
}

const changedTables = (before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): readonly string[] => [...after].filter(([name, held]) => before.get(name) !== held).map(([name]) => name);

/** What the routes leave to a queue, events and records of model calls, is written before anything is compared. */
const settled = (app: Installation) => vi.waitFor(async () => expect(readyResponseSchema.parse((await app.call(undefined, { method: 'GET', url: '/readyz' })).json()).audit.queued).toBe(0), { timeout: 30_000, interval: 50 });

async function prove(app: Installation, step: Step): Promise<void> {
  // a person's activity time is written by whichever of their requests comes first, and is no part of the action
  await app.sql('UPDATE users SET last_active_at = now() WHERE last_active_at IS NULL');
  const refusals: Readonly<Record<Refusal, () => Promise<Restore>>> = { 'every append': () => refuseEveryAppend(app.database), 'its own event': () => refuseEvents(app.database, step.events) };
  const kept = (before: Awaited<ReturnType<typeof stored>>, after: Awaited<ReturnType<typeof stored>>) => changedTables(before.tables, after.tables).filter((table) => !(step.may ?? []).includes(table));
  for (const what of ['every append', 'its own event'] as const) {
    await step.arm?.();
    await settled(app);
    const restore = await refusals[what]();
    const before = await stored(app);
    const recorded = await countOfEvents(app.database, step.events);
    const asked = stub.bodies.length;
    const answer = await step.send();
    (step.refused ?? unrecorded)(answer);
    await settled(app);
    if (step.model !== undefined) {
      // with every append refused the route is stopped at its first event, which may come before the model is called
      if (what === 'its own event') expect(stub.bodies.length - asked, 'calls to the model with its own event refused').toBe(step.model.calls);
      expect(answer.body).not.toContain(step.model.said);
    }
    await step.left?.(what);
    const after = await stored(app);
    expect(kept(before, after), `changed with ${what} refused`).toEqual([]);
    expect(after.files, `files with ${what} refused`).toEqual(before.files);
    expect(await countOfEvents(app.database, step.events)).toBe(recorded);
    await restore();
  }
  await step.arm?.();
  await settled(app);
  const before = await stored(app);
  const counts = await Promise.all(step.events.map((event) => countOfEvents(app.database, [event])));
  const asked = stub.bodies.length;
  (step.done ?? succeeded)(await step.send());
  await settled(app);
  if (step.model !== undefined) {
    expect(stub.bodies.length - asked, 'calls to the model').toBe(step.model.calls);
    await step.model.kept();
  }
  for (const [at, event] of step.events.entries()) expect(await countOfEvents(app.database, [event]), event).toBeGreaterThan(counts[at] ?? 0);
  const after = await stored(app);
  // the comparison that holds a refused action still can see this action
  if (step.changes !== false) expect([...kept(before, after), ...(JSON.stringify(after.files) === JSON.stringify(before.files) ? [] : ['a file'])]).not.toEqual([]);
  await expectNothingMarked(app.database);
}

describe('a route whose event the database refuses', () => {
  const each = async (row: keyof typeof CASES): Promise<void> => {
    const { mode = 'user_based', steps, answers, hidden } = CASES[row];
    const app = await install(mode, { env, modelUrl: stub.url, ...(answers === undefined ? {} : { answers }), ...(hidden === true ? { declares: WHERE_A_TYPE_IS_HIDDEN } : {}) });
    // under single sign-on the case signs in itself, so the person here is another
    const session = await app.signIn(app.people.first);
    const built = await steps({ app, session });
    // two steps may refuse the same event, one for each kind of the thing made, and a step refuses one
    if (row in ROUTE_CASES) expect([...new Set(built.map((step) => step.events.join()))], 'the events the register says this case refuses, each in a step of its own').toEqual(ROUTE_CASES[row as keyof typeof ROUTE_CASES]);
    for (const step of built) await prove(app, step);
  };

  it.each(Object.keys(ROUTE_CASES) as (keyof typeof ROUTE_CASES)[])('changes nothing for %s, and does it once the event is stored', each);

  it.each(MODEL_CALL_READS)('releases nothing the model gave for %s, and answers once the event is stored', each);
});

describe('a queued event the database refuses', () => {
  const VIEW_EVENTS = ['investigation.view.save', 'investigation.view.rename', 'investigation.view.delete'];
  const PATTERN_EVENTS = ['pattern.save', 'pattern.share', 'pattern.change', 'pattern.delete'];
  const PATTERN = { sourceId: 'demo', kind: 'definition', name: marked('a pattern name'), definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] } };

  it('fails no save, rename or delete of a named view, and is only missing from the trail', async () => {
    const app = await install('user_based', { env, modelUrl: stub.url });
    const world: World = { app, session: await app.signIn(app.people.first) };
    const id = await openInvestigation(world);
    await settled(app);
    const restore = await refuseEvents(app.database, VIEW_EVENTS);

    const view = await saveView(world, id);
    const renamed = await ok(world, { method: 'PUT', url: `/v1/investigations/${id}/views/${view.id}`, headers: ifMatch(view.version), payload: { name: marked('second name') } });
    await ok(world, post(`/v1/investigations/${id}/views/${view.id}/delete`, {}, ifMatch(namedViewSchema.parse(renamed.json()).version)));

    await settled(app);
    await restore();
    expect(await countOfEvents(app.database, VIEW_EVENTS)).toBe(0);
    // the count sees these events when they are stored
    await saveView(world, id);
    await settled(app);
    expect(await countOfEvents(app.database, VIEW_EVENTS)).toBe(1);
    await expectNothingMarked(app.database);
  });

  it('fails no save, share, change or delete of a saved pattern, and counts each event it loses', async () => {
    const app = await install('user_based', { env, modelUrl: stub.url });
    const world: World = { app, session: await app.signIn(app.people.first) };
    const failed = async () => readyResponseSchema.parse((await app.call(undefined, { method: 'GET', url: '/readyz' })).json()).audit.failed;
    await settled(app);
    const before = await failed();
    const restore = await refuseEvents(app.database, PATTERN_EVENTS);

    const saved = savedPatternSchema.parse((await ok(world, post('/v1/patterns', PATTERN))).json());
    const shared = savedPatternSchema.parse((await ok(world, { method: 'PUT', url: `/v1/patterns/${saved.id}`, payload: { expectedVersion: saved.version, visibility: 'shared' } })).json());
    const renamed = savedPatternSchema.parse((await ok(world, { method: 'PUT', url: `/v1/patterns/${saved.id}`, payload: { expectedVersion: shared.version, name: marked('second pattern name') } })).json());
    await ok(world, { method: 'DELETE', url: `/v1/patterns/${saved.id}`, headers: ifMatch(renamed.version) });

    await settled(app);
    await restore();
    expect(await countOfEvents(app.database, PATTERN_EVENTS)).toBe(0);
    expect((await failed()) - before).toBe(PATTERN_EVENTS.length);
    // the count sees these events when they are stored
    await ok(world, post('/v1/patterns', PATTERN));
    await settled(app);
    expect(await countOfEvents(app.database, PATTERN_EVENTS)).toBe(1);
    await expectNothingMarked(app.database);
  });
});
