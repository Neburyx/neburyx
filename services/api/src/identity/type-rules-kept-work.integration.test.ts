import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entityViewKey, investigationResponseSchema, openInvestigationResponseSchema, summaryResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { startModelStub } from '../testing/ai-delivery-rig.js';
import { makeAskFolder } from '../testing/ask-folder.js';
import { useInstallations, type Installation, type Sent, type Session } from '../testing/installation.js';
import { fileOf } from '../testing/mapping.js';
import { RULED_SOURCE, ruledWorld } from '../testing/type-rules-world.js';
import { fixtureList, makeWatchlistsFolder, removeWatchlistsFolders } from '../testing/watchlists.js';

/**
 * What a person made before a rule hid types from their role, read again by that person. The rule is added to the mapping file of a started installation and
 * recorded with `neburyx type-rules record`; the work is read while the application still runs on the old file, and again once it is started on the new one.
 * Over the product's own sign-in, role policy and AI features on Postgres.
 */
const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const folder = mkdtempSync(join(tmpdir(), 'nbx-kept-work-'));
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const close of closers.reverse()) await close();
  rmSync(folder, { recursive: true, force: true });
  removeWatchlistsFolders();
});

const RULE = { investigator: { entities: ['vault'], relationships: ['KNOWS'] } };
// nothing but what a rule on these types hides is named so in this source
const HIDDEN = /vault|KNOWS|KEPT_IN|OPENS|Known people|acquainted|secret/i;

const PERSON = { sourceId: 'demo', entityType: 'person', stableId: 'p1' } as const;
const SHOWN = [entityViewKey(PERSON), entityViewKey({ sourceId: 'demo', entityType: 'vault', stableId: 'v-secret' })];
/** What the model is scripted to say: it names what the rule will hide. */
const SAID = 'The person opens the vault v-secret.';
const INTENTS = {
  sharedVault: { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'person', stableId: '$id' }, attributeType: 'vault', via: 'OPENS' } },
};

/** The declarations with the name screened against the lists, for every type that reads a name. */
const screened = (entities: unknown) => (entities as readonly { readonly search?: readonly string[] }[]).map((entity) => (entity.search?.includes('name') === true ? { ...entity, screening: { names: ['name'] } } : entity));

interface SavedList {
  readonly list: { readonly items: readonly { readonly checkId: string; readonly label?: string; readonly figures: readonly unknown[] }[] };
}
const checksOf = (saved: SavedList) => saved.list.items.map(({ checkId, label }) => (label === undefined ? checkId : `${checkId} ${label}`));
const figuresOf = (saved: SavedList) => saved.list.items.flatMap((item) => item.figures);

/** For what the application does after it has answered, on a loaded machine. */
const PATIENCE = { timeout: 20_000, interval: 50 };

const post = (url: string, payload: object): Sent => ({ method: 'POST', url, payload, headers: { 'idempotency-key': `kept-${randomUUID()}` } });
const get = (url: string): Sent => ({ method: 'GET', url });

async function started() {
  const stub = await startModelStub();
  closers.push(() => stub.close());
  const tokenKey = join(folder, 'token.key');
  writeFileSync(tokenKey, `${'7'.repeat(64)}\n`);
  chmodSync(tokenKey, 0o600);
  const { entities, relationships, derived, patterns } = RULED_SOURCE;
  const [source] = parseMapping(fileOf(RULED_SOURCE), 'ruled.yaml').sources;
  if (source === undefined) throw new Error('the mapping has a source');
  const world = ruledWorld(source);
  const installation: Installation = await install('user_based', {
    declares: { entities: screened(entities), relationships, derived, patterns },
    respond: world.respond,
    enterprise: { modelBaseUrl: stub.url },
    env: {
      NEBURYX_SUMMARY_TOKEN_KEY_FILE: tokenKey,
      NEBURYX_ASK_MAX_RETRIES: '0',
      NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS),
      NEBURYX_WATCHLISTS_FOLDER: makeWatchlistsFolder({ 'a-list.json': JSON.stringify(fixtureList()) }, ['a-list.json']),
    },
  });
  const person: Session = await installation.signIn(installation.people.first);
  return { installation, stub, person, unanswered: world.unanswered };
}

describe('what was made before a rule of the mapping file hid types from a role', () => {
  it('gives the person the rule hides them from none of it, in a chat, AI notes, an agent run, a saved checked list and a screening', async () => {
    const { installation, stub, person, unanswered } = await started();
    const call = (sent: Sent) => installation.call(person, sent);
    const made = async (sent: Sent) => {
      const answer = await call(sent);
      expect(answer.statusCode, `${sent.url}: ${answer.body}`).toBeLessThan(300);
      return answer;
    };

    const { investigation } = openInvestigationResponseSchema.parse((await made(post('/v1/investigations', { sourceId: 'demo', entity: PERSON }))).json());
    const at = `/v1/investigations/${investigation.id}`;
    const runs = `/v1/agent/investigations/${investigation.id}/runs`;
    const ASKED = '{"route":"ask","intent":"sharedVault","entities":{"id":"p1"}}';
    const ANSWER = JSON.stringify({ sentences: [{ text: SAID, cites: ['r1'] }] });
    const ask = (...replies: readonly string[]) => {
      stub.script(ASKED, ...replies, '{"done":true}', ANSWER);
      return made(post('/v1/assistant/turns', { sourceId: 'demo', investigationId: investigation.id, message: 'What does p1 open?', viewElementKeys: SHOWN }));
    };

    await ask();

    // notes keep a sentence only of safe words. The first cites the vault; the second cites only what stays visible, and was drawn from a view that held the vault
    stub.script(JSON.stringify({ sentences: [{ text: 'These records are shown.', cites: ['n1', 'n2'] }, { text: 'The record shows a person.', cites: ['n1'] }] }));
    const summary = summaryResponseSchema.parse(
      (await made(post('/v1/summary', { investigationId: investigation.id, sourceId: 'demo', entities: [PERSON, { sourceId: 'demo', entityType: 'vault', stableId: 'v-secret' }], edges: [], aggregates: [], derived: [] }))).json(),
    );
    if (summary.status !== 'ok') throw new Error(`no summary: ${JSON.stringify(summary)}`);
    const { draft } = investigationResponseSchema.parse((await made(get(at))).json());
    const copied = await made(post(`${at}/draft/ai-notes`, { summaryToken: summary.summaryToken, version: draft.version }));
    expect(copied.json(), copied.body).toMatchObject({ copied: 2 });

    stub.script('{"done":true}');
    const { runId } = (await made(post(runs, { sourceId: 'demo', selection: [entityViewKey(PERSON)] }))).json<{ runId: string }>();
    await vi.waitFor(async () => expect((await made(get(`${runs}/${runId}`))).body).not.toMatch(/"(running|waiting)"/), PATIENCE);
    await made(post(`${at}/checked-lists`, { runId }));

    // started again with nothing changed, so that what is withheld below is the rule's doing and not the restart's
    await installation.restartDeclaring({});

    // a screening is held in the memory of the process, so it is made after that restart and ends with the next one
    const turn = await ask('{"tool":"screen_list","values":{"elements":["r1","r3"]}}');
    const screeningId = /"screeningId":"([^"]+)"/.exec(turn.body)?.[1];
    expect(screeningId, turn.body).toBeDefined();

    const reads = {
      chat: `/v1/assistant/investigations/${investigation.id}/thread`,
      notes: `${at}/draft/ai-notes`,
      run: `${runs}/${runId}`,
      result: `${runs}/${runId}/result`,
      runList: `${runs}/${runId}/checked-list`,
      savedList: `${at}/checked-list`,
      screening: `${at}/screenings/${String(screeningId)}`,
    };
    type Name = keyof typeof reads;
    const names = Object.keys(reads) as Name[];
    const read = async () => Object.fromEntries(await Promise.all(names.map(async (name) => [name, await call(get(reads[name]))] as const))) as Record<Name, Awaited<ReturnType<typeof call>>>;
    type Read = Awaited<ReturnType<typeof read>>;
    const statusesOf = (answers: Read) => Object.fromEntries(names.map((name) => [name, answers[name].statusCode]));
    const nothingHidden = (answers: Read) => {
      for (const name of names) expect(`${JSON.stringify(answers[name].headers)}\n${answers[name].body}`, name).not.toMatch(HIDDEN);
    };
    // a turn is written to the thread after it is answered
    await vi.waitFor(async () => expect((await call(get(reads.chat))).json<{ turns: unknown[] }>().turns).toHaveLength(2), PATIENCE);

    const before = await read();
    expect(statusesOf(before)).toEqual({ chat: 200, notes: 200, run: 200, result: 200, runList: 200, savedList: 200, screening: 200 });
    // each of these names what the rule hides, so its absence afterwards is not for want of it
    for (const name of ['chat', 'notes', 'result', 'runList', 'savedList', 'screening'] as const) expect(before[name].body, name).toMatch(HIDDEN);
    expect(checksOf(before.savedList.json())).toEqual(expect.arrayContaining(['run-patterns:1 Own vault', 'run-patterns:3 Known people']));
    expect(figuresOf(before.savedList.json())).not.toEqual([]);
    expect(before.notes.json<{ entries: { sentences: unknown[] }[] }>().entries.map((entry) => entry.sentences.length)).toEqual([2]);
    expect([...unanswered]).toEqual([]);

    let recorded: Read | undefined;
    await installation.restartDeclaring({ hidden_types: RULE }, async () => {
      recorded = await read();
    });
    const after = await read();

    // recorded, and the application not yet started again: the file it runs on is no longer the recorded one, so it shows none of it
    if (recorded === undefined) throw new Error('nothing was read before the restart');
    nothingHidden(recorded);
    expect(statusesOf(recorded)).toEqual({ chat: 503, notes: 503, run: 503, result: 503, runList: 503, savedList: 503, screening: 503 });

    nothingHidden(after);
    expect(statusesOf(after)).toEqual({ chat: 200, notes: 200, run: 404, result: 409, runList: 404, savedList: 200, screening: 404 });
    // the chat keeps the questions the person typed and says their access changed, and nothing of what they were answered
    const TURN = ['accessChanged', 'at', 'id', 'outcome', 'question', 'route', 'seq'];
    expect(after.chat.json<{ turns: object[] }>().turns.map((each) => Object.keys(each).sort())).toEqual([TURN, TURN]);
    expect(after.notes.json<{ entries: { sentences: unknown[] }[] }>().entries.map((entry) => entry.sentences)).toEqual([[]]);
    expect(after.result.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'record-no-longer-valid' } } });
    // the list saved before the rule is now a stale one: no figure of its run, and no check of a hidden pattern, named or not
    expect(checksOf(after.savedList.json())).toEqual(['read-selection', 'widen', 'run-patterns:0 Shared items', 'run-patterns:1 Owned items', 'find-cycles', 'rank-and-group', 'flow-summary', 'shared-identifiers']);
    expect(figuresOf(after.savedList.json())).toEqual([]);
  });
});
