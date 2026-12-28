import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentPlanResponseSchema, entityViewKey, investigationResponseSchema, MAX_READ_REFS, openInvestigationResponseSchema, pathSegmentOf, savedPatternSchema, summaryResponseSchema, SYSTEM_ACTOR_ID, type ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import type { LightMyRequestResponse } from 'fastify';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createLookupTransport } from '../lookup/transport.js';
import { startModelStub } from '../testing/ai-delivery-rig.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { DONE, ROUTE_TO_W1 } from '../testing/ai-delivery-paths.js';
import { entityRows } from '../testing/entity-fixtures.js';
import { useInstallations, type Installation, type Sent, type Session } from '../testing/installation.js';
import { LOOKUP_HOST, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { startStandin, type Standin } from '../testing/lookup-standin.js';
import { plainNode } from '../testing/normalize-fixtures.js';

/**
 * A change of the person between two reads of one request, over the product's own sign-in, sessions and role policy on Postgres. The change is made by the database itself, in a trigger on the record of an event the
 * request writes on its way, so that it lands after the request has begun and read, and before it answers.
 * For a case summary whose one model call is its last, the change is made while the stand-in of the model service holds that call's reply.
 */
const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const folder = mkdtempSync(join(tmpdir(), 'nbx-person-changed-'));
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const close of closers.reverse()) await close();
  removeLookupFolders();
  removeAskFolders();
  rmSync(folder, { recursive: true, force: true });
});

const WIDGET = { entityType: 'widget', stableId: 'W-1' };
const IN_DEMO = { sourceId: 'demo', ...WIDGET };
const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };
const ANSWER_TEXT = 'Widget W-1 is listed.';
const ANSWER = JSON.stringify({ sentences: [{ text: ANSWER_TEXT, cites: ['r1'] }] });
const PRESET = { id: 'shared-gizmos', name: 'Shared gizmos', template: 'shared-attribute', bind: { anchor: 'widget', attribute: 'gizmo', via: 'LINKS' } };
const WIDGET_NODE = plainNode(['Widget'], { widgetId: 'W-1' });
/** A source that answers the preset with a widget nothing else shares a gizmo with. */
const unshared = (call: ExecuteCall): Promise<ExecuteOutcome> | undefined => {
  if (call.templateId === 'shared-attribute-count') return Promise.resolve({ status: 'rows', rows: [{ matches: 0, anchorBounded: false, skipped: false }] });
  if (call.templateId !== 'shared-attribute') return undefined;
  return Promise.resolve({ status: 'rows', rows: [{ a: WIDGET_NODE, skipped: false, bounded: false, b: null, xs: null, ras: null, rbs: null, shared: null, evidenceCut: null }] });
};
const EMAIL = 'ivo.lowe@example.test';
const PERSONAL_DATA = [{ type: 'widget', label: 'Widget', stable_id: 'widgetId', pii: [{ property: 'email', class: 'email' }] }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }];
const withEmail = (call: ExecuteCall): Promise<ExecuteOutcome> | undefined => (call.templateId === 'entity-load' ? Promise.resolve(entityRows(plainNode(['Widget'], { widgetId: 'W-1', email: EMAIL }))) : undefined);

/** The intents of the source's folder: the one the scripted route names, and one whose read is heavy where the source says so. */
const INTENTS = {
  widgetById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'widget', stableId: '$id' } } },
  sharedGizmo: { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'widget', stableId: '$id' }, attributeType: 'gizmo', via: 'LINKS' } },
};
/** A draft that cites the one element these requests send. */
const DRAFT = JSON.stringify({ sentences: [{ text: ANSWER_TEXT, cites: ['n1'] }] });

type Change = 'withdrawn' | 'role' | 'disabled';
const CHANGES: readonly Change[] = ['withdrawn', 'role', 'disabled'];
const statementOf = (change: Change, userId: string): string => {
  if (change === 'withdrawn') return `DELETE FROM public.source_grants WHERE user_id = '${userId}' AND source_id = 'demo'`;
  return change === 'role' ? `UPDATE public.users SET role = 'viewer' WHERE id = '${userId}'` : `UPDATE public.users SET status = 'disabled' WHERE id = '${userId}'`;
};

/** What an answer is, with what differs between two answers to the same request left out. */
const shapeOf = (answer: LightMyRequestResponse): unknown => {
  const { error } = answer.json() as { readonly error?: { readonly code: string; readonly details?: { readonly reason?: string } } };
  return [answer.statusCode, error?.code, error?.details?.reason];
};
const CHANGED = [409, 'CONFLICT', 'read-access-changed'];
const GONE = [404, 'NOT_FOUND', undefined];
const SIGNED_OUT = [401, 'UNAUTHENTICATED', undefined];
/** The answers of a route with none of its own: a lost source is as one that is not there, a person who can no longer act is as one not signed in, and every other change is a conflict. */
const USUAL: Readonly<Record<Change, unknown>> = { withdrawn: GONE, role: CHANGED, disabled: SIGNED_OUT };

interface Held {
  readonly installation: Installation;
  readonly person: Session;
  call(sent: Sent): Promise<LightMyRequestResponse>;
  /** Arms one change, made as the next event of this action is stored. */
  change(action: string, change: Change): Promise<void>;
  /** `change` with a statement of its own. */
  arm(action: string, statement: string): Promise<void>;
  /** Whether the armed change was made. */
  changed(): Promise<boolean>;
  restore(): Promise<void>;
  /** The events of the request that refused it: what the record holds of the answer beside what the request had done. */
  denied(answer: LightMyRequestResponse): Promise<readonly unknown[]>;
}

async function held(options: Parameters<typeof install>[1] = {}): Promise<Held> {
  const installation = await install('user_based', options);
  await installation.sql('CREATE TABLE public.proof_change (action text PRIMARY KEY, statement text NOT NULL)');
  await installation.sql(`CREATE FUNCTION public.proof_apply() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    DECLARE armed text;
    BEGIN
      DELETE FROM public.proof_change WHERE action = NEW.action RETURNING statement INTO armed;
      IF armed IS NOT NULL THEN EXECUTE armed; END IF;
      RETURN NULL;
    END $$`);
  await installation.sql('CREATE TRIGGER proof_after AFTER INSERT ON public.audit_events FOR EACH ROW EXECUTE FUNCTION public.proof_apply()');
  const person = await installation.signIn(installation.people.first);
  const arm = async (action: string, statement: string): Promise<void> => {
    await installation.sql('INSERT INTO public.proof_change (action, statement) VALUES ($1, $2)', [action, statement]);
  };
  return {
    installation,
    person,
    call: (sent) => installation.call(person, sent),
    change: (action, change) => arm(action, statementOf(change, person.userId)),
    arm,
    changed: async () => (await installation.sql('SELECT action FROM public.proof_change')).length === 0,
    restore: async () => {
      await installation.sql('DELETE FROM public.proof_change');
      await installation.sql("UPDATE users SET role = 'investigator', status = 'active' WHERE id = $1", [person.userId]);
      await installation.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'demo', $2) ON CONFLICT DO NOTHING", [person.userId, SYSTEM_ACTOR_ID]);
    },
    denied: (answer) => installation.sql("SELECT action, result, source_id FROM audit_events WHERE trace_id = $1 AND result = 'denied'", [String(answer.headers['x-trace-id'])]),
  };
}

/** What the rounds of a case failed with: a round that fails does not keep the ones after it from being run. */
const failures: string[] = [];
afterEach(() => expect(failures.splice(0).join('\n\n')).toBe(''));

/** Runs every round, whatever became of the one before, putting the person back after each; the case then fails with every round that failed. */
async function everyRound<T>(of: Held, rounds: readonly T[], labelOf: (round: T) => string, run: (round: T) => Promise<void>, after?: () => unknown): Promise<void> {
  for (const round of rounds) {
    try {
      await run(round);
    } catch (error) {
      failures.push(`${labelOf(round)}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await of.restore();
      await after?.();
    }
  }
}

/** A source that returns every element asked for, and makes one change of the person while it answers a read, so that it lands after the request has read and before anything that follows. */
function changingSource() {
  const source = {
    /** The reads of elements by reference. */
    parts: 0,
    /** Made once, while the next read is answered; still set where no read was. */
    during: undefined as (() => Promise<unknown>) | undefined,
    respond: (call: ExecuteCall): Promise<ExecuteOutcome> | undefined => {
      let outcome: ExecuteOutcome;
      if (call.templateId === 'entity-load') outcome = entityRows(WIDGET_NODE);
      else if (call.templateId === 'entity-load-many') {
        source.parts += 1;
        const refs = call.parameters['refs'] as readonly { readonly stableId: string }[];
        outcome = { status: 'rows', rows: refs.map(({ stableId }, i) => ({ i, dup: false, n: plainNode(['Widget'], { widgetId: stableId }) })) };
      } else return undefined;
      const during = source.during;
      source.during = undefined;
      return during === undefined ? Promise.resolve(outcome) : during().then(() => outcome);
    },
  };
  return source;
}

/**
 * The request is answered while nothing changes, and then refused for each change made as the event of `action` is stored, with one refusal on record: a `denied` event under the action of the route for a
 * lost source, and `request.withheld` for any other change.
 */
async function refusedBetween(of: Held, sent: () => Sent, action: string, { answers = USUAL, lostUnder = action }: { readonly answers?: Readonly<Record<Change, unknown>>; readonly lostUnder?: string } = {}): Promise<void> {
  const before = await of.call(sent());
  expect(before.statusCode, `${sent().url} ${before.body}`).toBeLessThan(300);
  await everyRound(of, CHANGES, (change) => change, async (change) => {
    const label = `${sent().url} with ${change}`;
    await of.change(action, change);
    const answer = await of.call(sent());
    expect(await of.changed(), `${label}: the change was made`).toBe(true);
    expect(shapeOf(answer), `${label}: ${answer.body}`).toEqual(answers[change]);
    const lost = change === 'withdrawn' && answer.statusCode === 404;
    await vi.waitFor(async () => expect(await of.denied(answer), label).toEqual([expect.objectContaining(lost ? { action: lostUnder, source_id: 'demo' } : { action: 'request.withheld' })]));
  });
}

const post = (url: string, payload: object, keyed = false): Sent => ({ method: 'POST', url, payload, ...(keyed ? { headers: { 'idempotency-key': `changed-${randomUUID()}` } } : {}) });

async function opened(of: Held): Promise<string> {
  const answer = await of.call(post('/v1/investigations', { sourceId: 'demo', entity: IN_DEMO }));
  return openInvestigationResponseSchema.parse(answer.json()).investigation.id;
}

describe('the search and graph reads of a person who changes between the read and the answer', () => {
  it('release nothing for a grant withdrawn, a role changed or the person disabled', async () => {
    const of = await held();
    await refusedBetween(of, () => post('/v1/search/entities', { sourceId: 'demo', text: 'W-1' }), 'entity.search');
    await refusedBetween(of, () => post('/v1/graph/expand', { sourceId: 'demo', ref: WIDGET, neighborTypes: ['gizmo'] }), 'graph.expand');
    await refusedBetween(of, () => ({ method: 'GET', url: `/v1/entities/demo/widget/${pathSegmentOf('W-1')}` }), 'entity.load');
    await refusedBetween(of, () => post('/v1/graph/read-refs', { sourceId: 'demo', entities: [IN_DEMO], edges: [], aggregates: [], derived: [] }), 'graph.read_refs');
  });
});

describe('the saved work of a person who changes while it is answered', () => {
  it('releases nothing of an opened investigation, a saved run, a preset run or a run of a definition', async () => {
    const of = await held({ declares: { patterns: [PRESET] }, respond: unshared });
    const investigation = await opened(of);
    await refusedBetween(of, () => ({ method: 'GET', url: `/v1/investigations/${investigation}` }), 'investigation.open');
    const pattern = savedPatternSchema.parse((await of.call(post('/v1/patterns', { sourceId: 'demo', kind: 'definition', name: 'A pattern', definition: DEFINITION }, true))).json()).id;
    await refusedBetween(of, () => post(`/v1/patterns/${pattern}/run`, { anchor: WIDGET }, true), 'pattern.run');
    await refusedBetween(of, () => post('/v1/patterns/run', { sourceId: 'demo', definition: DEFINITION, anchor: WIDGET }, true), 'pattern.run');
    await refusedBetween(of, () => post(`/v1/templates/${PRESET.id}/run`, { sourceId: 'demo', params: { ref: WIDGET } }, true), 'entity.shared_attribute_run');
  });

  it('keeps no investigation opened for a person who changed while its entity was read', async () => {
    const of = await held();
    const investigations = async () => (await of.installation.sql('SELECT id FROM investigations')).length;
    await opened(of);
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const before = await investigations();
      await of.change('entity.load', change);
      const answer = await of.call(post('/v1/investigations', { sourceId: 'demo', entity: IN_DEMO }));
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(USUAL[change]);
      expect(await investigations(), change).toBe(before);
    });
  });
});

describe('the exports and evidence packs of a person who changes while one is made or taken', () => {
  it('releases no export, and a file kept from that moment is refused when it is asked for', async () => {
    const of = await held();
    const investigation = await opened(of);
    const create = (): Sent => post(`/v1/investigations/${investigation}/exports`, { kind: 'view', format: 'json', entities: [IN_DEMO] }, true);
    await refusedBetween(of, create, 'export.create');
    const files = async () => (await of.installation.sql('SELECT id FROM exports')).map((row) => String(row['id']));
    // a disabled person can ask for nothing, so only changes after which the person still can
    const rounds = [
      // a Viewer may not export at all, so the download is refused for that before the binding of the file is compared
      { name: 'role', statement: statementOf('role', of.person.userId), made: USUAL.role, taken: [403, 'ACCESS_DENIED', 'export-not-allowed'] },
      // the file is the person's own, so a lost grant is answered as the changed access it is and not as a file that is not there
      { name: 'withdrawn', statement: statementOf('withdrawn', of.person.userId), made: USUAL.withdrawn, taken: [403, 'ACCESS_DENIED', 'access-changed'] },
      // a role that may still export: only the binding of the kept file to the access it was made under refuses it
      { name: 'another role that may export', statement: `UPDATE public.users SET role = 'administrator' WHERE id = '${of.person.userId}'`, made: CHANGED, taken: [403, 'ACCESS_DENIED', 'access-changed'] },
    ];
    await everyRound(of, rounds, (round) => round.name, async ({ name, statement, made: refusedAs, taken: onDownload }) => {
      const before = await files();
      await of.arm('export.create', statement);
      const answer = await of.call(create());
      expect(await of.changed(), `${name}: the change was made`).toBe(true);
      expect(shapeOf(answer), `${name}: ${answer.body}`).toEqual(refusedAs);
      const made = (await files()).filter((id) => !before.includes(id));
      expect(made, `${name}: the file was kept`).toHaveLength(1);
      // still changed: the file made under the access the request began with is not handed out under the new one
      const taken = await of.call({ method: 'GET', url: `/v1/exports/${String(made[0])}/download` });
      expect(shapeOf(taken), `${name}: ${taken.body}`).toEqual(onDownload);
      expect(taken.headers['content-disposition']).toBeUndefined();
    });
  });

  it('refuses a download as a download refuses changed access', async () => {
    const of = await held();
    const investigation = await opened(of);
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const made = (await of.call(post(`/v1/investigations/${investigation}/exports`, { kind: 'view', format: 'json', entities: [IN_DEMO] }, true))).json() as { readonly id: string };
      await of.change('export.download', change);
      const answer = await of.call({ method: 'GET', url: `/v1/exports/${made.id}/download` });
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(change === 'disabled' ? SIGNED_OUT : [403, 'ACCESS_DENIED', 'access-changed']);
      expect(answer.headers['content-disposition']).toBeUndefined();
    });
  });

  it('keeps no evidence pack made while the person changed', async () => {
    const of = await held();
    const investigation = await opened(of);
    const capture = (): Sent => post(`/v1/investigations/${investigation}/evidence-packs`, { entities: [IN_DEMO] }, true);
    const packs = async () => (await of.installation.sql('SELECT pack_id FROM evidence_packs')).length;
    const changed = [409, 'CONFLICT', 'pack-binding-changed'];
    expect((await of.call(capture())).statusCode).toBeLessThan(300);
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const before = await packs();
      await of.change('graph.read_refs', change);
      const answer = await of.call(capture());
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(change === 'withdrawn' ? GONE : change === 'disabled' ? SIGNED_OUT : changed);
      expect(await packs(), change).toBe(before);
    });
  });
});

/** The application with the AI features over a stand-in of the model service on the loopback address. */
async function withModel(options: Parameters<typeof install>[1] = {}) {
  const stub = await startModelStub();
  closers.push(() => stub.close());
  const tokenKey = join(folder, `token-${randomUUID()}.key`);
  writeFileSync(tokenKey, `${'7'.repeat(64)}\n`);
  chmodSync(tokenKey, 0o600);
  const of = await held({ ...options, enterprise: { modelBaseUrl: stub.url }, env: { NEBURYX_SUMMARY_TOKEN_KEY_FILE: tokenKey, NEBURYX_ASK_MAX_RETRIES: '0', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS), ...options.env } });
  return { ...of, stub, investigation: await opened(of) };
}
type WithModel = Awaited<ReturnType<typeof withModel>>;

const summaryOf = (of: WithModel): Sent => post('/v1/summary', { investigationId: of.investigation, sourceId: 'demo', entities: [IN_DEMO], edges: [], aggregates: [], derived: [] }, true);
const turnOf = (of: WithModel, over: object = {}): Sent => post('/v1/assistant/turns', { sourceId: 'demo', investigationId: of.investigation, message: 'Which widgets are shown?', viewElementKeys: [], ...over });
/** How the turn of a request was closed on record. */
const closingOf = (of: Held, answer: LightMyRequestResponse) => of.installation.sql("SELECT result, detail->'turn'->>'failureKind' AS kind, detail->'turn'->>'cause' AS cause FROM audit_events WHERE trace_id = $1 AND action = 'assistant.turn.closed'", [String(answer.headers['x-trace-id'])]);
/** How the closing event of a turn says each change ended it: access that changed is a refusal of the turn, the other two are how it failed. One event closes a turn, whatever ended it. */
const CLOSED: Readonly<Record<Change, object>> = { withdrawn: { result: 'failed', kind: 'not-found', cause: null }, role: { result: 'refused', kind: null, cause: 'read-access-changed' }, disabled: { result: 'failed', kind: 'unauthenticated', cause: null } };
/** What refused the request of a turn, beside the event that closed it: a source that was taken away is on record under the read, the other two as an answer withheld. */
const REFUSED_BY: Readonly<Record<Change, string>> = { withdrawn: 'graph.read_refs', role: 'request.withheld', disabled: 'request.withheld' };
const STREAMED: Readonly<Record<Change, string>> = { withdrawn: 'NOT_FOUND', role: 'CONFLICT', disabled: 'UNAUTHENTICATED' };

describe('the AI answers of a person who changes while one is made', () => {
  it('send the model nothing more of a case summary, and keep no draft', async () => {
    const source = changingSource();
    const of = await withModel({ respond: source.respond });
    of.stub.script(DRAFT);
    expect((await of.call(summaryOf(of))).statusCode).toBe(200);
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const sent = of.stub.bodies.length;
      source.during = () => of.installation.sql(statementOf(change, of.person.userId));
      of.stub.script(DRAFT);
      const answer = await of.call(summaryOf(of));
      expect(source.during, `${change}: the change was made while the elements were read`).toBeUndefined();
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(USUAL[change]);
      expect(answer.body).not.toContain('summaryToken');
      expect(of.stub.bodies.length, change).toBe(sent);
    }, () => void (source.during = undefined));
  });

  it('keep no draft, no reply text and no values of a case summary whose access changed while its last model call was out', async () => {
    const of = await withModel();
    const calls = (answer: LightMyRequestResponse) =>
      of.installation.sql('SELECT c.reply_text, c.values_text FROM summary_run_calls c JOIN summary_runs r ON r.id = c.run_id WHERE r.trace_id = $1', [String(answer.headers['x-trace-id'])]);
    const closed = (answer: LightMyRequestResponse) => of.installation.sql("SELECT result, detail->'summary'->>'outcome' AS outcome FROM audit_events WHERE trace_id = $1 AND action = 'ai.case-summary.closed'", [String(answer.headers['x-trace-id'])]);
    const before = of.stub.bodies.length;
    of.stub.script(DRAFT);
    const given = await of.call(summaryOf(of));
    expect(given.statusCode, given.body).toBe(200);
    expect(of.stub.bodies.length, 'a draft of one call').toBe(before + 1);
    await vi.waitFor(async () => expect(await calls(given)).toEqual([{ reply_text: expect.any(String), values_text: expect.stringMatching(/./) }]));
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      of.stub.script(DRAFT);
      let made = false;
      of.stub.duringNext(async () => {
        await of.installation.sql(statementOf(change, of.person.userId));
        made = true;
      });
      const answer = await of.call(summaryOf(of));
      expect(made, `${change}: the change was made while the model call was out`).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(USUAL[change]);
      expect(answer.body).not.toContain('summaryToken');
      await vi.waitFor(async () => expect(await closed(answer), change).toEqual([{ result: 'refused', outcome: 'access-changed' }]));
      // the values were stored before the call that was sent, which is what the record says of it
      await vi.waitFor(async () => expect(await calls(answer), change).toEqual([{ reply_text: null, values_text: expect.stringMatching(/./) }]));
    });
  });

  it('copy nothing into the AI notes', async () => {
    const of = await withModel();
    const version = async () => investigationResponseSchema.parse((await of.call({ method: 'GET', url: `/v1/investigations/${of.investigation}` })).json()).draft.version;
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      of.stub.script(DRAFT);
      const drafted = summaryResponseSchema.parse((await of.call(summaryOf(of))).json());
      if (drafted.status !== 'ok') throw new Error('the summary was not drafted');
      const before = await version();
      await of.change('ai.case-summary.copy_attempted', change);
      const answer = await of.call(post(`/v1/investigations/${of.investigation}/draft/ai-notes`, { summaryToken: drafted.summaryToken, version: before }));
      expect(await of.changed()).toBe(true);
      // a copy answers any lost right of a person who can still act as access denied
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(change === 'disabled' ? SIGNED_OUT : [403, 'ACCESS_DENIED', undefined]);
      await of.restore();
      expect(await version(), change).toBe(before);
    });
  });

  it('send the model nothing more of an assistant turn, keep nothing of it and close it as refused', async () => {
    const of = await withModel();
    const threads = async () => (await of.installation.sql('SELECT id FROM assistant_turns')).length;
    // the turn rows of one request, found through the run of its own trace
    const rowsOf = async (answer: LightMyRequestResponse) =>
      (await of.installation.sql('SELECT t.id FROM assistant_turns t JOIN assistant_runs r ON r.id = t.run_id WHERE r.trace_id = $1', [String(answer.headers['x-trace-id'])])).length;
    const turn = async () => {
      of.stub.script(ROUTE_TO_W1, DONE, ANSWER);
      return of.call(turnOf(of));
    };
    expect((await turn()).statusCode).toBe(200);
    await vi.waitFor(async () => expect(await threads()).toBe(1));
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const sent = of.stub.bodies.length;
      const kept = await threads();
      await of.change('assistant.route', change);
      const answer = await turn();
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(USUAL[change]);
      expect(answer.body).not.toContain(ANSWER_TEXT);
      expect(of.stub.bodies.length, change).toBe(sent + 1);
      expect(await closingOf(of, answer), change).toEqual([CLOSED[change]]);
      await vi.waitFor(async () => expect(await of.denied(answer), change).toEqual([expect.objectContaining({ action: REFUSED_BY[change] })]));
      await of.restore();
      // records are written in the order they were queued, so once the later turn's own row is there nothing of the refused one is still to come
      const later = await turn();
      expect(later.statusCode).toBe(200);
      await vi.waitFor(async () => expect(await rowsOf(later), change).toBe(1));
      // the later turn's own row and no other
      expect([await rowsOf(answer), await threads()], change).toEqual([0, kept + 1]);
    });
  });

  it('keep no reply text and no answered turn of an assistant turn whose access changed as it was being closed', async () => {
    const of = await withModel();
    const threads = async () => (await of.installation.sql('SELECT id FROM assistant_turns')).length;
    // the turn rows of one request, found through the run of its own trace
    const rowsOf = async (answer: LightMyRequestResponse) =>
      (await of.installation.sql('SELECT t.id FROM assistant_turns t JOIN assistant_runs r ON r.id = t.run_id WHERE r.trace_id = $1', [String(answer.headers['x-trace-id'])])).length;
    const replies = async (answer: LightMyRequestResponse) =>
      (await of.installation.sql('SELECT c.reply_text FROM assistant_run_calls c JOIN assistant_runs r ON r.id = c.run_id WHERE r.trace_id = $1 AND c.reply_text IS NOT NULL', [String(answer.headers['x-trace-id'])])).length;
    const turn = async () => {
      of.stub.script(ROUTE_TO_W1, DONE, ANSWER);
      return of.call(turnOf(of));
    };
    // records are written in the order they were queued, so once the row of a later turn is there nothing of the earlier one is still to come
    const later = async () => {
      const answer = await turn();
      expect(answer.statusCode, answer.body).toBe(200);
      await vi.waitFor(async () => expect(await rowsOf(answer)).toBe(1));
      return answer;
    };
    const given = await later();
    await vi.waitFor(async () => expect(await replies(given)).toBeGreaterThan(0));
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const kept = await threads();
      await of.change('assistant.turn.closed', change);
      const answer = await turn();
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(USUAL[change]);
      await of.restore();
      await later();
      expect([await replies(answer), await rowsOf(answer), await threads()], change).toEqual([0, 0, kept + 1]);
    });
  });

  it('stream nothing more to a person who changed, whether at the last model call or earlier, and close an earlier one as refused', async () => {
    const of = await withModel();
    const streamed = async () => {
      of.stub.script(ROUTE_TO_W1, DONE, ANSWER);
      return of.call({ ...turnOf(of), headers: { accept: 'application/x-ndjson' } });
    };
    const lastOf = (answer: LightMyRequestResponse) => JSON.parse(answer.body.trim().split('\n').at(-1) ?? '{}') as { readonly event?: string; readonly code?: string };
    const given = await streamed();
    expect(given.body).toContain(ANSWER_TEXT);
    await everyRound(of, CHANGES, (change) => `${change} at the closing event`, async (change) => {
      // the closing event is the last thing stored before the answer is written, so only the look at the delivery can see this change
      await of.change('assistant.turn.closed', change);
      const late = await streamed();
      expect(await of.changed()).toBe(true);
      expect(lastOf(late), `${change}: ${late.body}`).toMatchObject({ event: 'error', code: STREAMED[change] });
      expect(late.body).not.toContain(ANSWER_TEXT);
      await vi.waitFor(async () => expect(await of.denied(late), change).toEqual([expect.objectContaining({ action: REFUSED_BY[change] })]));
    });
    await everyRound(of, CHANGES, (change) => `${change} once the route was chosen`, async (change) => {
      const sent = of.stub.bodies.length;
      await of.change('assistant.route', change);
      const early = await streamed();
      expect(await of.changed()).toBe(true);
      expect(early.body).not.toContain(ANSWER_TEXT);
      expect(of.stub.bodies.length, change).toBe(sent + 1);
      expect(await closingOf(of, early), change).toEqual([CLOSED[change]]);
      await vi.waitFor(async () => expect(await of.denied(early), change).toEqual([expect.objectContaining({ action: REFUSED_BY[change] })]));
    });
  });
});

/** A source whose shared attribute is so widely shared that a question about it stops to be confirmed, and then answers like the preset's. */
const heavy = (call: ExecuteCall): Promise<ExecuteOutcome> | undefined =>
  call.templateId === 'shared-attribute-count' ? Promise.resolve({ status: 'rows', rows: [{ matches: 1_000_000, anchorBounded: false, skipped: false }] }) : unshared(call);

describe('the answers of Ask to a person who changes while the source is read', () => {
  const recorded = (of: Held, answer: LightMyRequestResponse, action: string) => of.installation.sql('SELECT result FROM audit_events WHERE trace_id = $1 AND action = $2', [String(answer.headers['x-trace-id']), action]);

  it('release nothing of a question or of a continued question, and record neither as answered', async () => {
    const stub = await startModelStub();
    closers.push(() => stub.close());
    const of = await held({ respond: heavy, enterprise: { modelBaseUrl: stub.url }, env: { NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS), NEBURYX_ASK_MAX_RETRIES: '0' } });
    const question = (intent: string): Sent => {
      stub.script(`{"intent":"${intent}","entities":{"id":"W-1"}}`);
      return post('/v1/ask', { sourceId: 'demo', question: 'What of widget W-1?' });
    };
    // a token is bound to the access it was given under, so every continue asks for one of its own
    const continued = async (): Promise<Sent> => {
      const stopped = await of.call(question('sharedGizmo'));
      const token = (stopped.json() as { readonly answered?: { readonly continueToken?: string } }).answered?.continueToken;
      expect(token, stopped.body).toEqual(expect.any(String));
      return post('/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGizmo', entities: { id: 'W-1' }, continueToken: token });
    };
    const cases = [
      { name: 'ask', action: 'ask.question', read: 'entity.load', sent: () => Promise.resolve(question('widgetById')) },
      { name: 'continue', action: 'ask.continue', read: 'entity.shared_attribute_run', sent: continued },
    ];
    for (const { name, action, read, sent } of cases) {
      const given = await of.call(await sent());
      expect(given.statusCode, `${name}: ${given.body}`).toBe(200);
      await everyRound(of, CHANGES, (change) => `${name} with ${change}`, async (change) => {
        const label = `${name} with ${change}`;
        const armed = await sent();
        await of.change(read, change);
        const answer = await of.call(armed);
        expect(await of.changed(), `${label}: the change was made`).toBe(true);
        expect(shapeOf(answer), `${label}: ${answer.body}`).toEqual(USUAL[change]);
        await vi.waitFor(async () => expect(await recorded(of, answer, action), label).toContainEqual({ result: 'refused' }));
        expect(await recorded(of, answer, action), label).not.toContainEqual({ result: 'success' });
      });
    }
  });
});

/** A finished run of the person with more keys than one read takes, bound to what a run started now would be bound to. */
async function finishedRun(of: WithModel): Promise<string> {
  const captured = await of.call(post(`/v1/investigations/${of.investigation}/evidence-packs`, { entities: [IN_DEMO] }, true));
  expect(captured.statusCode, captured.body).toBeLessThan(300);
  const [pack] = await of.installation.sql('SELECT policy_version FROM evidence_packs ORDER BY created_at DESC LIMIT 1');
  const plan = agentPlanResponseSchema.parse((await of.call({ method: 'GET', url: '/v1/agent/plan' })).json());
  const references = Array.from({ length: MAX_READ_REFS + 1 }, (_, at) => entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: `W-${at + 1}` }));
  const entry = { stepId: 'step-1', stepKey: 'read-selection', tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 1, timeMs: 3 }, references };
  const runId = randomUUID();
  await of.installation.sql(
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, pattern_list_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, ended_at, expires_at, owner_id, lease_until, step_summary, steps, usage_steps, completed_calls, released)
     VALUES ($1, $2, $3, 'demo', true, $4, $5, $6, $7, 'finished', 100, 60000, 10, 1000, 1000, now(), now() + interval '1 minute', now(), now() + interval '1 hour', $8, now(), $9::jsonb, $10::jsonb, 1, 1, true)`,
    [runId, of.person.userId, of.investigation, pack?.['policy_version'], of.installation.versions.mapping, plan.version, of.installation.versions.patterns, randomUUID(), JSON.stringify([{ key: 'read-selection', producesLeads: false, state: 'done' }]), JSON.stringify([entry])],
  );
  return runId;
}

describe('a reading of a run in more than one call for a person who changes between two of them', () => {
  const recorded = (of: Held, answer: LightMyRequestResponse) => of.installation.sql("SELECT action, result, source_id FROM audit_events WHERE trace_id = $1 AND (result = 'denied' OR action = 'checked-list.save.refused' OR detail ? 'savedList')", [String(answer.headers['x-trace-id'])]);

  /** A new run for every change, since a run is bound to the access it was made under; `action` is the route's own, under which the gate records each of its reads. */
  async function refusedBetweenTwoCalls(of: WithModel, source: ReturnType<typeof changingSource>, sent: (runId: string) => Sent, action: string, savedByTheFirst: number): Promise<void> {
    const first = sent(await finishedRun(of));
    const before = source.parts;
    const given = await of.call(first);
    expect(given.statusCode, given.body).toBeLessThan(300);
    expect(source.parts - before, 'one call for each part of the keys').toBeGreaterThan(1);
    const saved = async () => (await of.installation.sql('SELECT id FROM checked_lists ORDER BY id')).map((row) => String(row['id']));
    expect(await saved()).toHaveLength(savedByTheFirst);
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const next = sent(await finishedRun(of));
      const lists = await saved();
      // made while the first of the request's calls is answered, so before the second is asked
      source.during = () => of.installation.sql(statementOf(change, of.person.userId));
      const answer = await of.call(next);
      expect(source.during, `${change}: the change was made between the calls`).toBeUndefined();
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(USUAL[change]);
      // the earlier list stands as it was: a save that stored would have put another in its place
      expect(await saved(), change).toEqual(lists);
      await vi.waitFor(async () => expect(await recorded(of, answer), change).toEqual([expect.objectContaining(change === 'withdrawn' ? { action, result: 'denied', source_id: 'demo' } : { action: 'request.withheld', result: 'denied' })]));
    }, () => void (source.during = undefined));
  }

  it('releases nothing of a run result', async () => {
    const source = changingSource();
    const of = await withModel({ respond: source.respond });
    await refusedBetweenTwoCalls(of, source, (runId) => ({ method: 'GET', url: `/v1/agent/investigations/${of.investigation}/runs/${runId}/result` }), 'agent.run.result.read', 0);
  });

  it('saves no checked list', async () => {
    const source = changingSource();
    const of = await withModel({ respond: source.respond });
    await refusedBetweenTwoCalls(of, source, (runId) => post(`/v1/investigations/${of.investigation}/checked-lists`, { runId }), 'checked-list.save', 1);
  });
});

describe('the outside lookup of a person who changes while it is sent', () => {
  let standin: Standin;

  async function lookup() {
    standin = await startStandin();
    closers.push(() => standin.close());
    const file = makeLookupFile(lookupFileText({ id: 'outside-one', label: 'Outside one', url: `https://${LOOKUP_HOST}:${standin.port}/v1/check`, kind: 'check', fields: [{ entityType: 'widget', property: 'widgetId', parameter: 'subject_id' }] }));
    const of = await held({ env: { NEBURYX_LOOKUP_CONFIG: file }, io: { lookupTransport: createLookupTransport({ resolve: () => Promise.resolve(['127.0.0.1']), ca: standin.ca, permitAddress: (address) => address === '127.0.0.1' }) } });
    const investigation = await opened(of);
    const approved = async (): Promise<Sent> => {
      const prepared = await of.call(post('/v1/lookup/prepare', { investigationId: investigation, destinationId: 'outside-one', ref: WIDGET }));
      expect(prepared.statusCode, prepared.body).toBe(200);
      return post('/v1/lookup/send', { approvalToken: (prepared.json() as { readonly approvalToken: string }).approvalToken });
    };
    return { ...of, approved };
  }

  it('sends nothing for a person who changed before the request leaves', async () => {
    const of = await lookup();
    expect((await of.call(await of.approved())).statusCode).toBe(200);
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const send = await of.approved();
      const received = standin.requests.length;
      await of.change('entity.load', change);
      const answer = await of.call(send);
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(change === 'withdrawn' ? GONE : change === 'disabled' ? SIGNED_OUT : [409, 'CONFLICT', 'lookup-changed']);
      expect(standin.requests.length, change).toBe(received);
    });
  });

  it('sends nothing for a person who changed once the send was on record', async () => {
    const of = await lookup();
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const send = await of.approved();
      const received = standin.requests.length;
      await of.change('lookup.send', change);
      const answer = await of.call(send);
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(change === 'withdrawn' ? GONE : change === 'disabled' ? SIGNED_OUT : [409, 'CONFLICT', 'lookup-changed']);
      expect(standin.requests.length, change).toBe(received);
    });
  });

  it('withholds the result of a lookup that had already left', async () => {
    const of = await lookup();
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      const send = await of.approved();
      const received = standin.requests.length;
      await of.change('lookup.outcome', change);
      const answer = await of.call(send);
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(change === 'disabled' ? SIGNED_OUT : [403, 'ACCESS_DENIED', 'lookup-result-withheld']);
      expect(standin.requests.length, change).toBe(received + 1);
    });
  });
});

describe('values shown without the mask to a person who changes while the answer is made', () => {
  /** The product's role policy with the reveal switched on, which only tests do. */
  const revealing = (built: ProfileExtension): ProfileExtension => ({ ...built, policyProvider: () => createRolePolicy({ reveal: true }) });

  it('are released by no core read to a person whose access changed', async () => {
    const of = await held({ identity: revealing, declares: { entities: PERSONAL_DATA }, respond: withEmail });
    const grant = () => of.installation.sql('UPDATE source_grants SET view_sensitive = true WHERE user_id = $1', [of.person.userId]);
    const read: Sent = { method: 'GET', url: `/v1/entities/demo/widget/${pathSegmentOf('W-1')}?mask=false` };
    await grant();
    const given = await of.call(read);
    expect(given.statusCode, given.body).toBe(200);
    expect(given.body).toContain(EMAIL);
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      await of.change('entity.load', change);
      const answer = await of.call(read);
      expect(await of.changed()).toBe(true);
      expect(shapeOf(answer), `${change}: ${answer.body}`).toEqual(USUAL[change]);
      expect(answer.body).not.toContain(EMAIL);
    }, grant);
  });

  it('are released to nobody whose access changed: access denied, or not signed in once they can no longer act', async () => {
    const of = await withModel({ identity: revealing });
    await of.installation.sql('UPDATE source_grants SET view_sensitive = true WHERE user_id = $1', [of.person.userId]);
    of.stub.script(ROUTE_TO_W1, DONE, ANSWER);
    const given = await of.call(turnOf(of, { mask: false }));
    expect(given.statusCode, given.body).toBe(200);
    await everyRound(of, CHANGES, (change) => change, async (change) => {
      await of.change('assistant.turn.closed', change);
      of.stub.script(ROUTE_TO_W1, DONE, ANSWER);
      const answer = await of.call(turnOf(of, { mask: false }));
      expect(await of.changed()).toBe(true);
      expect([answer.statusCode, (answer.json() as { readonly error?: { readonly code: string } }).error?.code], `${change}: ${answer.body}`).toEqual(change === 'disabled' ? [401, 'UNAUTHENTICATED'] : [403, 'ACCESS_DENIED']);
      expect(answer.body).not.toContain(ANSWER_TEXT);
    }, () => of.installation.sql('UPDATE source_grants SET view_sensitive = true WHERE user_id = $1', [of.person.userId]));
  });
});
