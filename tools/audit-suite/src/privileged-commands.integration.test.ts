import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deleteInvestigationResponseSchema, investigationResponseSchema, savedPatternSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import type { Task } from '../../../services/api/src/jobs/tasks.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { rows } from '../../../services/api/src/testing/database.js';
import type { Installation, Sent, Session } from '../../../services/api/src/testing/installation.js';
import { expectNothingMarked } from './marked-events.js';
import { SOURCE_LOGIN, useMarkedInstallations } from './marked-installations.js';
import { COMMAND_CASES, jobProblems, JOBS } from './privileged.js';
import { settled } from './route-calls.js';
import { sourceTestCommand } from './source-server.js';
import { countOfEvents, refuseEveryAppend, refuseEvents, type Restore } from './refusing.js';
import { openInvestigation } from './work.js';

type Answer = Awaited<ReturnType<Installation['call']>>;

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };
const CAL = marked('cal.example');
const folder = mkdtempSync(join(tmpdir(), 'audit-commands-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The application as installed, with the scheduled jobs it registers. */
async function installed() {
  let tasks: readonly Task[] = [];
  const app = await install('user_based', { registered: (registered) => (tasks = registered) });
  return { app, job: (name: string) => tasks.find((task) => task.name === name), names: tasks.map((task) => task.name) };
}

async function ok(app: Installation, session: Session, request: Sent): Promise<Answer> {
  const answer = await app.call(session, request);
  expect(answer.statusCode, answer.body).toBeLessThan(300);
  return answer;
}

const tablesBut = async (app: Installation, ...left: readonly string[]): Promise<string> => {
  // names and rows, as the helper writes them
  const tables = JSON.parse(await app.tables()) as readonly (readonly [string, unknown])[];
  return JSON.stringify(tables.filter(([name]) => !left.includes(name)));
};

/** Runs the action under each way of refusing its events, holding the database and the files still, then with both accepted. */
async function prove(app: Installation, events: readonly string[], action: () => Promise<boolean>, ...left: readonly string[]): Promise<void> {
  const refusals: Readonly<Record<string, () => Promise<Restore>>> = { 'every append': () => refuseEveryAppend(app.database), 'its own event': () => refuseEvents(app.database, events) };
  for (const [what, refuse] of Object.entries(refusals)) {
    const restore = await refuse();
    const before = { tables: await tablesBut(app, ...left), files: app.files(), events: await countOfEvents(app.database, events) };
    expect(await action(), `succeeded with ${what} refused`).toBe(false);
    expect({ tables: await tablesBut(app, ...left), files: app.files(), events: await countOfEvents(app.database, events) }, `changed with ${what} refused`).toEqual(before);
    await restore();
  }
  const counted = await countOfEvents(app.database, events);
  const before = { tables: await tablesBut(app, ...left), files: app.files() };
  expect(await action()).toBe(true);
  expect(await countOfEvents(app.database, events)).toBeGreaterThan(counted);
  // the comparison that holds a refused action still can see this action
  expect({ tables: await tablesBut(app, ...left), files: app.files() }).not.toEqual(before);
  await settled(app);
  await expectNothingMarked(app.database);
}

describe('the scheduled jobs', () => {
  it('are each listed, and each listed one is registered', async () => {
    const { names } = await installed();
    expect(jobProblems(names, JOBS)).toEqual([]);
  });

  /** What each marked job without a test of its own needs before it has something to remove. */
  const DUE: Readonly<Record<string, (app: Installation, session: Session) => Promise<void>>> = {
    'purge-deleted-investigations': async (app, session) => {
      const id = await openInvestigation({ app, session });
      const { version } = investigationResponseSchema.parse((await ok(app, session, { method: 'GET', url: `/v1/investigations/${id}` })).json()).investigation;
      deleteInvestigationResponseSchema.parse((await ok(app, session, { method: 'DELETE', url: `/v1/investigations/${id}`, headers: { 'if-match': `"${version}"` } })).json());
      await rows(app.database.ownerUrl, `UPDATE investigations SET deleted_at = now() - interval '40 days', purge_after = now() - interval '1 day' WHERE id = $1`, [id]);
    },
    'purge-deleted-patterns': async (app, session) => {
      const made = savedPatternSchema.parse((await ok(app, session, { method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name: marked('a pattern'), definition: DEFINITION } })).json());
      await ok(app, session, { method: 'DELETE', url: `/v1/patterns/${made.id}`, headers: { 'if-match': `"${made.version}"` } });
      await rows(app.database.ownerUrl, `UPDATE saved_patterns SET deleted_at = now() - interval '40 days', purge_after = now() - interval '1 day' WHERE id = $1`, [made.id]);
    },
  };

  it('have a case here for each marked one that no other test proves', () => {
    const unproved = Object.entries(JOBS)
      .filter(([, job]) => job.events.length > 0 && job.named === undefined)
      .map(([name]) => name);
    expect(Object.keys(DUE)).toEqual(unproved);
  });

  it.each(Object.keys(DUE))('%s removes nothing while its event is refused, and removes it once the event is stored', async (name) => {
    const { app, job } = await installed();
    const session = await app.signIn(app.people.first);
    await DUE[name]?.(app, session);
    const task = job(name);
    if (task === undefined) throw new Error(`the job ${name} is not registered`);
    await prove(app, JOBS[name]?.events ?? [], () => task.run(undefined).then(() => true, () => false));
  });
});

const COMMANDS: Readonly<Record<(typeof COMMAND_CASES)[number], () => Promise<void>>> = {
  grant: async () => {
    const { app } = await installed();
    await app.account(CAL);
    await prove(app, ['admin.grants.update'], async () => (await app.hostCommand('grant', CAL, 'demo')).code === 0);
  },
  revoke: async () => {
    const { app } = await installed();
    await app.account(CAL);
    expect((await app.hostCommand('grant', CAL, 'demo')).code).toBe(0);
    await prove(app, ['admin.grants.update'], async () => (await app.hostCommand('revoke', CAL, 'demo')).code === 0);
  },
  'test-source': async () => {
    const { app } = await installed();
    const { run } = sourceTestCommand(app, folder);
    await prove(app, ['source.capabilities'], async () => (await run()) === 0);
  },
  // what must not happen here is the write transaction, which no table shows
  'test-source --write-probe': async () => {
    const { app } = await installed();
    const { run, probe } = sourceTestCommand(app, folder);
    for (const refuse of [() => refuseEveryAppend(app.database), () => refuseEvents(app.database, ['source.write_probe'])]) {
      const restore = await refuse();
      expect(await run('--write-probe')).toBe(1);
      expect(probe.sessions, 'a write transaction was opened with its event refused').toEqual([]);
      await restore();
    }
    expect(await run('--write-probe')).toBe(0);
    expect(probe.sessions.length).toBeGreaterThan(0);
    // the marked login of the source is what the probe connects with
    expect(probe.settings.map((settings) => settings.username)).toContain(SOURCE_LOGIN);
    expect(await countOfEvents(app.database, ['source.write_probe'])).toBe(1);
    await settled(app);
    await expectNothingMarked(app.database);
  },
};

describe('a host command whose event the database refuses', () => {
  it.each(COMMAND_CASES)('%s ends in failure and changes nothing, and does it once the event is stored', async (name) => {
    await COMMANDS[name]();
  });
});
