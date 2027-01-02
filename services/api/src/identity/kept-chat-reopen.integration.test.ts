import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { assistantThreadResponseSchema, entityViewKey, investigationResponseSchema, openInvestigationResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { startModelStub } from '../testing/ai-delivery-rig.js';
import { makeAskFolder } from '../testing/ask-folder.js';
import { useInstallations, type Installation, type Sent, type Session } from '../testing/installation.js';
import { fileOf, type Json } from '../testing/mapping.js';
import { RULED_SOURCE, ruledWorld } from '../testing/type-rules-world.js';

/** A chat kept at a close and given back by the reopening: what is drawn of it, and what the model is sent with the first message after. */
const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const close of closers.reverse()) await close();
});

const PERSON = { sourceId: 'demo', entityType: 'person', stableId: 'p1' } as const;
// the person's name is marked sensitive, and every node of the world is named `needle`
const EARLIER = 'The record names needle.';
const ASKED = '{"route":"ask","intent":"sharedVault","entities":{"id":"p1"}}';
const ANSWER = JSON.stringify({ sentences: [{ text: EARLIER, cites: ['r1'] }] });
const INTENTS = {
  sharedVault: { parameters: ['id'], template: 'shared-attribute', settings: { ref: { entityType: 'person', stableId: '$id' }, attributeType: 'vault', via: 'OPENS' } },
};

const post = (url: string, payload: object): Sent => ({ method: 'POST', url, payload, headers: { 'idempotency-key': `reopen-${randomUUID()}` } });

async function keptAndReopened(change: (site: Installation, person: Session, folder: string) => Promise<unknown>) {
  const stub = await startModelStub();
  closers.push(() => stub.close());
  const { entities, relationships, derived, patterns } = RULED_SOURCE;
  const [source] = parseMapping(fileOf(RULED_SOURCE), 'ruled.yaml').sources;
  if (source === undefined) throw new Error('the mapping has a source');
  const folder = makeAskFolder(['demo'], INTENTS);
  const marked = (entities as readonly Json[]).map((entity) => (entity['type'] === 'person' ? { ...entity, pii: [{ property: 'name', class: 'name' }] } : entity));
  const site = await install('user_based', {
    declares: { entities: marked, relationships, derived, patterns },
    respond: ruledWorld(source).respond,
    enterprise: { modelBaseUrl: stub.url },
    env: { NEBURYX_ASK_MAX_RETRIES: '0', NEBURYX_ASK_MAPPING_FOLDER: folder, NEBURYX_ASSISTANT_THREAD_RETENTION: 'keep' },
  });
  const person = await site.signIn(site.people.first);
  // so that the model is sent the value and the answer that names it is kept bound to it
  await site.sql('UPDATE source_grants SET view_sensitive = true WHERE user_id = $1', [person.userId]);
  const made = async (sent: Sent) => {
    const answer = await site.call(person, sent);
    expect(answer.statusCode, `${sent.url}: ${answer.body}`).toBeLessThan(300);
    return answer;
  };
  const { investigation } = openInvestigationResponseSchema.parse((await made(post('/v1/investigations', { sourceId: 'demo', entity: PERSON }))).json());
  const at = `/v1/investigations/${investigation.id}`;
  const turn = (message: string, mask: boolean) => post('/v1/assistant/turns', { sourceId: 'demo', investigationId: investigation.id, message, viewElementKeys: [entityViewKey(PERSON)], mask });
  const thread = async (mask: boolean) => assistantThreadResponseSchema.parse((await made({ method: 'GET', url: `/v1/assistant/investigations/${investigation.id}/thread?mask=${mask}` })).json());

  stub.script(ASKED, '{"done":true}', ANSWER);
  await made(turn('What does p1 open?', false));
  await vi.waitFor(async () => expect((await thread(false)).turns).toHaveLength(1), { timeout: 20_000, interval: 50 });
  expect(JSON.stringify((await thread(false)).turns), 'the turn holds the sentence before anything changes').toContain(EARLIER);

  const versionOf = async () => investigationResponseSchema.parse((await made({ method: 'GET', url: at })).json()).investigation.version;
  await made(post(`${at}/status`, { status: 'closed', expectedVersion: await versionOf() }));
  await made(post(`${at}/status`, { status: 'open', expectedVersion: await versionOf() }));
  await change(site, person, folder);

  /** The drawn turns, then the first message after the reopening and everything the model was sent for it. */
  return async (mask: boolean) => {
    const drawn = await thread(mask);
    const before = stub.bodies.length;
    stub.restartLoop();
    // no read is asked for, so what the model is sent holds only what the application supplies
    stub.script('{"done":true}', JSON.stringify({ sentences: [{ text: 'A later sentence.', cites: ['r1'] }] }));
    const answer = await site.call(person, turn('And after that?', mask));
    return { drawn: JSON.stringify(drawn.turns), turns: drawn.turns, answer, sent: stub.bodies.slice(before).join('\n') };
  };
}

describe('a chat kept at a close, after the reopening', () => {
  it('is drawn with its answer and goes to the model with the first message where nothing changed', async () => {
    // started again as the cases below are, so that none of what they find is an effect of the start
    const first = await keptAndReopened((site) => site.restartDeclaring({}));
    const { drawn, answer, sent } = await first(false);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(drawn).toContain(EARLIER);
    expect(sent).toContain(EARLIER);
    // the words a hidden type would take away are there when nothing is hidden
    expect(drawn).toMatch(/vault/i);
    expect(sent).toMatch(/vault/i);
  });

  it('draws no answer of a turn written without the mask once the mask is on, and the model is sent no value of it', async () => {
    const first = await keptAndReopened(async () => undefined);
    const { drawn, turns, answer, sent } = await first(true);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(turns).toMatchObject([{ question: 'What does p1 open?' }]);
    expect(turns[0]).not.toHaveProperty('answer');
    expect(drawn).not.toContain('needle');
    expect(sent).not.toBe('');
    expect(sent).not.toContain('needle');
  });

  it('says access changed after another grant on the source, and the model is sent no earlier answer', async () => {
    const first = await keptAndReopened((site, person) => site.sql('UPDATE source_grants SET view_sensitive = false WHERE user_id = $1', [person.userId]));
    const { drawn, turns, answer, sent } = await first(false);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(turns).toMatchObject([{ accessChanged: true }]);
    expect(drawn).not.toContain('needle');
    expect(sent).not.toBe('');
    expect(sent).not.toContain('needle');
  });

  it('draws and sends nothing of a type hidden from the role since', async () => {
    const first = await keptAndReopened((site) => site.restartDeclaring({ hidden_types: { investigator: { entities: ['vault'], relationships: ['KNOWS'] } } }));
    const { drawn, turns, answer, sent } = await first(false);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(turns).toMatchObject([{ accessChanged: true }]);
    expect(turns[0]).not.toHaveProperty('answer');
    expect(drawn).not.toContain(EARLIER);
    expect(drawn).not.toMatch(/v-secret|vault|KNOWS/i);
    expect(sent).not.toBe('');
    expect(sent).not.toContain(EARLIER);
    expect(sent).not.toMatch(/v-secret|vault|KNOWS/i);
  });

  it.each<[string, number, (site: Installation, folder: string) => Promise<unknown>]>([
    ['removed from the file', 404, async (site, folder) => {
      // the Ask folder names its source, and a start is refused for one the file does not have
      renameSync(join(folder, 'demo'), join(folder, 'elsewhere'));
      await site.restartDeclaring({ id: 'elsewhere' });
    }],
    ['pointed at another server', 409, (site) => site.restartDeclaring({ uri: 'neo4j+s://moved.example.test:7687' })],
  ])('draws no earlier answer of a source %s since, and sends the model nothing', async (_name, status, moved) => {
    const first = await keptAndReopened((site, _person, folder) => moved(site, folder));
    const { drawn, turns, answer, sent } = await first(false);
    expect(turns).toMatchObject([{ question: 'What does p1 open?', unchecked: true }]);
    expect(turns[0]).not.toHaveProperty('answer');
    expect(drawn).not.toContain(EARLIER);
    expect(answer.statusCode, answer.body).toBe(status);
    expect(sent).toBe('');
  });
});
