import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentPlanResponseSchema, entityViewKey, MAX_READ_REFS, openInvestigationResponseSchema, screeningResponseSchema, summaryResponseSchema, SYSTEM_ACTOR_ID } from '@neburyx/contracts';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { startModelStub } from '../testing/ai-delivery-rig.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { entityRows } from '../testing/entity-fixtures.js';
import { useInstallations, type Sent } from '../testing/installation.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { fixtureList, makeWatchlistsFolder, NAMES_OF_THE_FIXTURE, removeWatchlistsFolders } from '../testing/watchlists.js';

/**
 * A change of the person between two reads of one request, over the product's own sign-in, sessions and role policy on Postgres. The change is written while the scripted source, or the stand-in of the model service, holds
 * its answer, so that it lands after the request has begun and before it answers.
 */
const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const folder = mkdtempSync(join(tmpdir(), 'nbx-person-changed-reads-'));
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const close of closers.reverse()) await close();
  removeAskFolders();
  removeWatchlistsFolders();
  rmSync(folder, { recursive: true, force: true });
});

const IN_DEMO = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
/** An invented address, declared personal data where a test needs a value the thread keeps as a reference to its element. */
const EMAIL = 'ivo.lowe@example.test';
const PERSONAL_DATA = [{ type: 'widget', label: 'Widget', stable_id: 'widgetId', pii: [{ property: 'email', class: 'email' }] }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }];
const keyOf = (stableId: string): string => entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId });
const draftOf = (stableId: string): string => JSON.stringify({ sentences: [{ text: `Widget ${stableId} is listed.`, cites: ['n1'] }] });
const DRAFT = draftOf('W-1');
const VIEW_ROUTE = '{"route":"view"}';
const DONE = '{"done":true}';
const toolCall = (tool: string, values: object = {}): string => JSON.stringify({ tool, values });

const CHANGES = ['withdrawn', 'role', 'disabled'] as const;
type Change = (typeof CHANGES)[number];
/** What a new request of the person is answered after each change. */
const REFUSED: Readonly<Record<Change, readonly unknown[]>> = { withdrawn: [404, 'NOT_FOUND', undefined], role: [409, 'CONFLICT', 'read-access-changed'], disabled: [401, 'UNAUTHENTICATED', undefined] };
/** What a request that shows stored sensitive values is answered: every change of role or grant as access denied. */
const REFUSED_REVEALING: Readonly<Record<Change, readonly unknown[]>> = { withdrawn: [403, 'ACCESS_DENIED', undefined], role: [403, 'ACCESS_DENIED', undefined], disabled: [401, 'UNAUTHENTICATED', undefined] };
/** How the closing event of a turn says each change ended it: a changed role refuses the turn, the other two are how it failed. */
const CLOSED: Readonly<Record<Change, object>> = { withdrawn: { result: 'failed', kind: 'not-found', cause: null }, role: { result: 'refused', kind: null, cause: 'read-access-changed' }, disabled: { result: 'failed', kind: 'unauthenticated', cause: null } };
/** The same for a turn that shows stored sensitive values: access denied for every change of role or grant. */
const CLOSED_REVEALING: Readonly<Record<Change, object>> = { withdrawn: { result: 'failed', kind: 'access-denied', cause: null }, role: { result: 'failed', kind: 'access-denied', cause: null }, disabled: { result: 'failed', kind: 'unauthenticated', cause: null } };
const shapeOf = (answer: LightMyRequestResponse): readonly unknown[] => {
  const { error } = answer.json<{ readonly error?: { readonly code?: string; readonly details?: { readonly reason?: string } } }>();
  return [answer.statusCode, error?.code, error?.details?.reason];
};

/** A source that answers each entity read by reference with a widget for each reference asked, under a name an approved list holds. */
function heldSource() {
  let armed: { readonly when: (ids: readonly string[]) => boolean | Promise<boolean>; readonly work: () => Promise<unknown> } | undefined;
  const source = {
    /** The stable ids of each entity read by reference, in the order made. */
    reads: [] as (readonly string[])[],
    /** Runs `work` once, before the first later read that `when` picks is answered. */
    during(when: (ids: readonly string[]) => boolean | Promise<boolean>, work: () => Promise<unknown>): void {
      armed = { when, work };
    },
    /** Whether the work is still waiting for its read; it waits no longer after this. */
    disarm(): boolean {
      const waiting = armed !== undefined;
      armed = undefined;
      return waiting;
    },
    respond: (call: ExecuteCall): Promise<ExecuteOutcome> | undefined => {
      const widget = (stableId: string) => plainNode(['Widget'], { widgetId: stableId, name: NAMES_OF_THE_FIXTURE[0] ?? '', email: EMAIL });
      if (call.templateId === 'entity-load') return Promise.resolve(entityRows(widget('W-1')));
      if (call.templateId !== 'entity-load-many') return undefined;
      const refs = call.parameters['refs'] as readonly { readonly stableId: string }[];
      const ids = refs.map(({ stableId }) => stableId);
      source.reads.push(ids);
      const outcome: ExecuteOutcome = { status: 'rows', rows: refs.map(({ stableId }, i) => ({ i, dup: false, n: widget(stableId) })) };
      const next = armed;
      if (next === undefined) return Promise.resolve(outcome);
      return Promise.resolve(next.when(ids)).then(async (picked) => {
        if (picked && armed === next) {
          armed = undefined;
          await next.work();
        }
        return outcome;
      });
    },
  };
  return source;
}

/** A person signed in with an investigation open on the source, over the stand-in of the model service. */
async function signedIn(more: { readonly env?: Readonly<Record<string, string>>; readonly declares?: Readonly<Record<string, unknown>> } = {}) {
  const source = heldSource();
  const stub = await startModelStub();
  closers.push(() => stub.close());
  const keyFile = join(folder, `token-${randomUUID()}.key`);
  writeFileSync(keyFile, `${'7'.repeat(64)}\n`);
  chmodSync(keyFile, 0o600);
  const installation = await install('user_based', {
    respond: source.respond,
    enterprise: { modelBaseUrl: stub.url },
    env: { NEBURYX_SUMMARY_TOKEN_KEY_FILE: keyFile, NEBURYX_ASK_MAX_RETRIES: '0', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']), ...more.env },
    ...(more.declares === undefined ? {} : { declares: more.declares }),
  });
  const person = await installation.signIn(installation.people.first);
  const call = (sent: Sent) => installation.call(person, sent);
  const post = (url: string, payload: object) => call({ method: 'POST', url, payload, headers: { 'idempotency-key': randomUUID() } });
  const opened = await post('/v1/investigations', { sourceId: 'demo', entity: IN_DEMO });
  const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation.id;
  const change = (kind: Change): Promise<unknown> => {
    if (kind === 'withdrawn') return installation.sql(`DELETE FROM public.source_grants WHERE user_id = '${person.userId}' AND source_id = 'demo'`);
    if (kind === 'role') return installation.sql(`UPDATE public.users SET role = 'viewer' WHERE id = '${person.userId}'`);
    return installation.sql(`UPDATE public.users SET status = 'disabled' WHERE id = '${person.userId}'`);
  };
  const restore = async (): Promise<void> => {
    await installation.sql("UPDATE users SET role = 'investigator', status = 'active' WHERE id = $1", [person.userId]);
    await installation.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'demo', $2) ON CONFLICT DO NOTHING", [person.userId, SYSTEM_ACTOR_ID]);
  };
  const turn = (message: string, over: object = {}) => post('/v1/assistant/turns', { sourceId: 'demo', investigationId: investigation, message, viewElementKeys: [], ...over });
  const traceOf = (answer: LightMyRequestResponse): string => String(answer.headers['x-trace-id']);
  /** The events of the request that refuse it, and those that say something of it was delivered. */
  const recorded = (answer: LightMyRequestResponse) => installation.sql("SELECT action, result, source_id FROM audit_events WHERE trace_id = $1 AND (result = 'denied' OR detail ? 'delivered') ORDER BY action", [traceOf(answer)]);
  const turnsStored = async (answer: LightMyRequestResponse) => (await installation.sql('SELECT t.id FROM assistant_turns t JOIN assistant_runs r ON r.id = t.run_id WHERE r.trace_id = $1', [traceOf(answer)])).length;
  /** A turn answered and in the thread. */
  const answeredTurn = async (answer: LightMyRequestResponse) => {
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json<{ readonly status: string }>().status, answer.body).toBe('answered');
    await vi.waitFor(async () => expect(await turnsStored(answer)).toBe(1));
  };
  const repliesStored = async (answer: LightMyRequestResponse) =>
    (await installation.sql('SELECT c.reply_text FROM assistant_run_calls c JOIN assistant_runs r ON r.id = c.run_id WHERE r.trace_id = $1 AND c.reply_text IS NOT NULL', [traceOf(answer)])).length;
  /**
   * The turn is closed in the record as `closed` says, and nothing of it is kept in the thread or among the run's replies. Records are written in the order they were queued, so the access is put back and a later turn, over W-1,
   * is waited for first: once its row is there nothing of the refused one is still to come.
   */
  const expectNothingKept = async (answer: LightMyRequestResponse, label: string, closed: object) => {
    await vi.waitFor(async () =>
      expect(await installation.sql("SELECT result, detail->'turn'->>'failureKind' AS kind, detail->'turn'->>'cause' AS cause FROM audit_events WHERE trace_id = $1 AND action = 'assistant.turn.closed'", [traceOf(answer)]), label).toEqual([closed]),
    );
    await restore();
    stub.restartLoop();
    stub.script(VIEW_ROUTE, toolCall('view'), DONE, draftOf('W-1'));
    await answeredTurn(await turn('what is in view', { viewElementKeys: [keyOf('W-1')] }));
    expect([await turnsStored(answer), await repliesStored(answer)], label).toEqual([0, 0]);
  };
  return { installation, source, stub, person, call, post, investigation, change, restore, turn, recorded, expectNothingKept, answeredTurn };
}

type SignedIn = Awaited<ReturnType<typeof signedIn>>;

const sizesOf = (reads: readonly (readonly string[])[]): readonly number[] => reads.map((ids) => ids.length);
/** A reading of one key more than a call of the reader takes, as the source is asked it: two reads for the first call of the reader and one for the second. */
const TWO_CALLS = [MAX_READ_REFS / 2, MAX_READ_REFS / 2, 1];

/** A finished run of the person in the investigation, made under their access now, whose checks read more keys than one call of the reader takes. */
async function finishedRun(of: SignedIn): Promise<string> {
  const captured = await of.post(`/v1/investigations/${of.investigation}/evidence-packs`, { entities: [IN_DEMO] });
  expect(captured.statusCode, captured.body).toBeLessThan(300);
  const [pack] = await of.installation.sql('SELECT policy_version FROM evidence_packs ORDER BY created_at DESC LIMIT 1');
  const plan = agentPlanResponseSchema.parse((await of.call({ method: 'GET', url: '/v1/agent/plan' })).json());
  const references = Array.from({ length: MAX_READ_REFS + 1 }, (_, at) => keyOf(`W-${at + 1}`));
  const entry = { stepId: 'step-1', stepKey: 'read-selection', tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 1, timeMs: 3 }, references };
  const runId = randomUUID();
  await of.installation.sql(
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, pattern_list_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, ended_at, expires_at, owner_id, lease_until, step_summary, steps, usage_steps, completed_calls, released)
     VALUES ($1, $2, $3, 'demo', true, $4, $5, $6, $7, 'finished', 100, 60000, 10, 1000, 1000, now(), now() + interval '1 minute', now(), now() + interval '1 hour', $8, now(), $9::jsonb, $10::jsonb, 1, 1, true)`,
    [runId, of.person.userId, of.investigation, pack?.['policy_version'], of.installation.versions.mapping, plan.version, of.installation.versions.patterns, randomUUID(), JSON.stringify([{ key: 'read-selection', producesLeads: false, state: 'done' }]), JSON.stringify([entry])],
  );
  return runId;
}

/**
 * Sends a read of a list whose keys take two calls of the reader, first with nothing changed and then once for each change, made as the last read of the first call is answered. A new list is made for every change, since a list is shown only
 * under the access it was made under.
 */
async function refusedBetweenTheCallsOfAList(of: SignedIn, listOf: () => Promise<Sent>): Promise<void> {
  const first = await listOf();
  let before = of.source.reads.length;
  const given = await of.call(first);
  expect(given.statusCode, given.body).toBe(200);
  // the figure of the entities the run read, which only a list that is shown holds
  expect(given.body).toContain('"value":101');
  expect(sizesOf(of.source.reads.slice(before))).toEqual(TWO_CALLS);
  for (const change of CHANGES) {
    const sent = await listOf();
    before = of.source.reads.length;
    of.source.during(() => of.source.reads.length - before === 2, () => of.change(change));
    const answer = await of.call(sent);
    expect(of.source.disarm(), change).toBe(false);
    expect(sizesOf(of.source.reads.slice(before)), `${change}: the second call of the keys followed the change`).toEqual(TWO_CALLS);
    expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(REFUSED[change]);
    expect(answer.body, change).not.toMatch(/"value"|"items"|read-selection/);
    await vi.waitFor(async () => expect(await of.recorded(answer), change).toContainEqual(expect.objectContaining({ result: 'denied', action: change === 'withdrawn' ? 'checked-list.read' : 'request.withheld' })));
    await of.restore();
  }
}

describe('a reading in more than one call of the reader, for a person who changes between two of them', () => {
  it('sends nothing of the checked list of a run', async () => {
    const of = await signedIn();
    await refusedBetweenTheCallsOfAList(of, async () => ({ method: 'GET', url: `/v1/agent/investigations/${of.investigation}/runs/${await finishedRun(of)}/checked-list` }));
  });

  it('sends nothing of a saved checked list', async () => {
    const of = await signedIn();
    await refusedBetweenTheCallsOfAList(of, async () => {
      const saved = await of.post(`/v1/investigations/${of.investigation}/checked-lists`, { runId: await finishedRun(of) });
      expect(saved.statusCode, saved.body).toBeLessThan(300);
      return { method: 'GET', url: `/v1/investigations/${of.investigation}/checked-list` };
    });
  });

  it('gives the model nothing of a view answer with an attached summary, and keeps no answer', async () => {
    const of = await signedIn();
    /** A question with a summary drafted under the person's access now, over another widget than the view holds, so the answer reads the view and then what only the summary names. */
    const summarised = async () => {
      of.stub.script(DRAFT);
      const drafted = await of.post('/v1/summary', { investigationId: of.investigation, sourceId: 'demo', entities: [IN_DEMO], edges: [], aggregates: [], derived: [] });
      expect(drafted.statusCode, drafted.body).toBe(200);
      const parsed = summaryResponseSchema.parse(drafted.json());
      const summaryToken = 'summaryToken' in parsed ? parsed.summaryToken : undefined;
      expect(summaryToken, drafted.body).toBeDefined();
      return () => {
        of.stub.restartLoop();
        of.stub.script(VIEW_ROUTE, draftOf('W-2'));
        return of.turn('what stands out here', { viewElementKeys: [keyOf('W-2')], summaryToken });
      };
    };
    const unchanged = await summarised();
    const sent = of.stub.bodies.length;
    await of.answeredTurn(await unchanged());
    expect(of.stub.bodies.length - sent, 'the router and the answer').toBe(2);
    for (const change of CHANGES) {
      const ask = await summarised();
      const models = of.stub.bodies.length;
      let before = 0;
      // the first read after the router is the view answer's read of the view
      of.source.during(() => {
        before = of.source.reads.length - 1;
        return of.stub.bodies.length > models;
      }, () => of.change(change));
      const answer = await ask();
      expect(of.source.disarm(), change).toBe(false);
      expect(of.source.reads.slice(before), `${change}: the read of what the summary names followed the change`).toEqual([['W-2'], ['W-1']]);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(REFUSED[change]);
      expect(of.stub.bodies.length - models, `${change}: the router alone was asked`).toBe(1);
      await of.expectNothingKept(answer, change, CLOSED[change]);
    }
  });

  it('gives the model nothing more after an analysis input read across the change, and keeps no answer', async () => {
    const of = await signedIn();
    const viewElementKeys = Array.from({ length: MAX_READ_REFS + 1 }, (_, at) => keyOf(`W-${at + 1}`));
    const ask = () => {
      of.stub.restartLoop();
      of.stub.script(VIEW_ROUTE, toolCall('view'), toolCall('rank_and_group'), DONE, DRAFT);
      return of.turn('which of these have the most links', { viewElementKeys });
    };
    let models = of.stub.bodies.length;
    await of.answeredTurn(await ask());
    expect(of.stub.bodies.length - models, 'the router, the view, the analysis and the answer').toBeGreaterThanOrEqual(4);
    for (const change of CHANGES) {
      models = of.stub.bodies.length;
      let before = 0;
      let ofTheInput = 0;
      // the third call of the model is the one that asked for the analysis, so the reads after it are its input's
      of.source.during(() => {
        if (of.stub.bodies.length - models !== 3) return false;
        if ((ofTheInput += 1) === 1) before = of.source.reads.length - 1;
        return ofTheInput === 2;
      }, () => of.change(change));
      const answer = await ask();
      expect(of.source.disarm(), change).toBe(false);
      expect(sizesOf(of.source.reads.slice(before)), `${change}: the second call of the input followed the change`).toEqual(TWO_CALLS);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(REFUSED[change]);
      expect(of.stub.bodies.length - models, `${change}: the model was not given the analysis`).toBe(3);
      await of.expectNothingKept(answer, change, CLOSED[change]);
    }
  });
});

describe('a screening read by a person who changes while it is read', () => {
  const SCREENED = [
    { type: 'widget', label: 'Widget', stable_id: 'widgetId', search: ['name'], screening: { names: ['name'] } },
    { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' },
  ];
  /** More elements than the source is asked for at once, so that reading them again takes two reads. */
  const HELD = MAX_READ_REFS / 2 + 1;
  const WIDGETS = Array.from({ length: HELD }, (_, at) => `W-${at + 1}`);

  it('sends none of it and records it as withheld', async () => {
    const of = await signedIn({ env: { NEBURYX_WATCHLISTS_FOLDER: makeWatchlistsFolder({ 'list.json': JSON.stringify(fixtureList()) }, ['list.json']) }, declares: { entities: SCREENED } });
    const screened = async (): Promise<Sent> => {
      of.stub.restartLoop();
      of.stub.script(VIEW_ROUTE, toolCall('view'), toolCall('screen_list', { elements: WIDGETS.map((_, at) => `n${at + 1}`) }), DONE, DRAFT);
      const turned = await of.turn('screen what is here', { viewElementKeys: WIDGETS.map(keyOf) });
      expect(turned.statusCode, turned.body).toBe(200);
      const screeningId = /"screeningId":"([0-9a-f-]{36})"/.exec(turned.body)?.[1];
      expect(screeningId, turned.body).toBeDefined();
      return { method: 'GET', url: `/v1/investigations/${of.investigation}/screenings/${screeningId}` };
    };
    const given = await of.call(await screened());
    expect(given.statusCode, given.body).toBe(200);
    expect(screeningResponseSchema.parse(given.json()).elements).toHaveLength(HELD);
    for (const change of CHANGES) {
      const sent = await screened();
      const before = of.source.reads.length;
      of.source.during(() => true, () => of.change(change));
      const answer = await of.call(sent);
      expect(of.source.disarm(), change).toBe(false);
      expect(sizesOf(of.source.reads.slice(before)), `${change}: a read of the elements followed the change`).toEqual([MAX_READ_REFS / 2, 1]);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(REFUSED[change]);
      expect(answer.body, change).not.toMatch(/invented-list|W-1|"matches"/);
      await vi.waitFor(async () => expect(await of.recorded(answer), change).toContainEqual(expect.objectContaining({ result: 'denied', action: change === 'withdrawn' ? 'screening.read' : 'request.withheld' })));
      await of.restore();
    }
  });
});

describe('the reads that rebuild the earlier turns of a chat, for a person who changes between them', () => {
  /**
   * An earlier turn that writes the address of W-1, made under the person's access now, and then the next turn of the chat, over a view of W-2 alone. The person may see personal data, so the thread keeps the address as a
   * reference to W-1, which the text of the earlier turns reads again.
   */
  async function nextTurn(of: SignedIn) {
    await of.installation.sql('UPDATE source_grants SET view_sensitive = true WHERE user_id = $1', [of.person.userId]);
    of.stub.restartLoop();
    of.stub.script(VIEW_ROUTE, toolCall('view'), DONE, JSON.stringify({ sentences: [{ text: `Widget W-1 uses ${EMAIL}.`, cites: ['n1'] }] }));
    await of.answeredTurn(await of.turn('what is in view', { viewElementKeys: [keyOf('W-1')], mask: false }));
    return () => {
      of.stub.restartLoop();
      of.stub.script(VIEW_ROUTE, toolCall('view'), DONE, draftOf('W-2'));
      return of.turn('and what else', { viewElementKeys: [keyOf('W-2')], mask: false });
    };
  }

  const isEarlier = (ids: readonly string[]): boolean => ids.includes('W-1');

  /** For each change: the next turn is refused, the model is sent `models` requests of it, and `reads` are all the reads of the source it makes. */
  async function refusedRebuilding(of: SignedIn, at: (change: Change, models: number) => void, sent: { readonly models: number; readonly reads: readonly (readonly string[])[] }): Promise<void> {
    for (const change of CHANGES) {
      const ask = await nextTurn(of);
      const models = of.stub.bodies.length;
      const before = of.source.reads.length;
      at(change, models);
      const answer = await ask();
      expect(of.source.disarm(), change).toBe(false);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(REFUSED_REVEALING[change]);
      expect(answer.body, change).not.toContain(EMAIL);
      expect(of.stub.bodies.length - models, `${change}: requests to the model`).toBe(sent.models);
      expect(of.source.reads.slice(before), `${change}: reads of the source`).toEqual(sent.reads);
      await of.expectNothingKept(answer, change, CLOSED_REVEALING[change]);
    }
  }

  it('reads what the earlier turns name once for the context and once for their text when nothing changes', async () => {
    const of = await signedIn({ declares: { entities: PERSONAL_DATA } });
    const ask = await nextTurn(of);
    const models = of.stub.bodies.length;
    const read: (readonly [string, number])[] = [];
    const note = (): void => {
      of.source.during((ids) => {
        read.push([ids.join(), of.stub.bodies.length - models]);
        note();
        return false;
      }, () => Promise.resolve());
    };
    note();
    await of.answeredTurn(await ask());
    // each read with the requests the model had before it: the context, the text, and the view as the model asks for it
    expect(read).toEqual([['W-1', 0], ['W-1', 1], ['W-2', 2]]);
    expect(of.stub.bodies.slice(models + 1).filter((body) => body.includes(EMAIL)), 'the text of the earlier turn is what carries the address').not.toEqual([]);
  });

  it('sends the model nothing when the change comes while the context is read', async () => {
    const of = await signedIn({ declares: { entities: PERSONAL_DATA } });
    await refusedRebuilding(of, (change) => of.source.during(isEarlier, () => of.change(change)), { models: 0, reads: [['W-1']] });
  });

  it('reads no text of them when the change comes between the context and the text', async () => {
    const of = await signedIn({ declares: { entities: PERSONAL_DATA } });
    await refusedRebuilding(of, (change) => of.stub.duringNext(() => of.change(change)), { models: 1, reads: [['W-1']] });
  });

  it('sends the model nothing of their text when the change comes while the text is read', async () => {
    const of = await signedIn({ declares: { entities: PERSONAL_DATA } });
    await refusedRebuilding(of, (change, models) => of.source.during((ids) => isEarlier(ids) && of.stub.bodies.length - models === 1, () => of.change(change)), { models: 1, reads: [['W-1'], ['W-1']] });
  });
});

describe('an agent run whose person changes during one of its reads', () => {
  it('ends cancelled for lost access, reads nothing further and releases nothing', async () => {
    const of = await signedIn();
    const run = async (): Promise<string> => {
      const started = await of.post(`/v1/agent/investigations/${of.investigation}/runs`, { sourceId: 'demo', selection: [keyOf('W-1')] });
      expect(started.statusCode, started.body).toBeLessThan(300);
      return started.json<{ readonly runId: string }>().runId;
    };
    const rowOf = async (runId: string) => (await of.installation.sql('SELECT state, cause, ended_at FROM agent_runs WHERE id = $1', [runId]))[0];
    const unchanged = await run();
    await vi.waitFor(async () => expect((await rowOf(unchanged))?.['ended_at']).not.toBeNull(), { timeout: 20_000 });
    expect((await rowOf(unchanged))?.['state']).toBe('found-nothing');
    for (const change of CHANGES) {
      let made = 0;
      // the first read of a run that is under way and whose start has been answered
      of.source.during(
        async () => (await of.installation.sql("SELECT 1 FROM agent_runs WHERE state = 'running' AND released")).length === 1,
        async () => {
          await of.change(change);
          made = of.installation.executor.calls.length;
        },
      );
      const runId = await run();
      await vi.waitFor(async () => expect((await rowOf(runId))?.['ended_at'], change).not.toBeNull(), { timeout: 20_000 });
      expect(of.source.disarm(), change).toBe(false);
      expect(await rowOf(runId), change).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
      expect(of.installation.executor.calls.slice(made).map((sent) => sent.templateId), `${change}: reads after the change`).toEqual([]);
      await vi.waitFor(async () => expect(await of.installation.sql("SELECT result, detail->'run'->>'state' AS state, detail->'run'->>'cause' AS cause FROM audit_events WHERE action = 'agent.run.closed' AND detail->'run'->>'runId' = $1", [runId]), change).toEqual([{ result: 'partial', state: 'cancelled', cause: 'access-lost' }]));
      await of.restore();
      // with the access put back, the run still gives no result
      const result = await of.call({ method: 'GET', url: `/v1/agent/investigations/${of.investigation}/runs/${runId}/result` });
      expect(result.statusCode, `${change}: ${result.body}`).toBeGreaterThanOrEqual(400);
      expect(result.body, change).not.toContain('W-1');
    }
  });
});
