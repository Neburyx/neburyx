/**
 * An installation with sign-in on is upgraded from an earlier release to the build under test, and put back, by the
 * steps an operator is given. An Administrator, an Investigator and a Viewer join and save work on the earlier release.
 * After the upgrade nobody reads anything until a grant, each role then gets what its role allows, with personal data
 * masked unless a person who may turn masking off asks for the values, and a file made before is refused. Going back
 * runs the rollback script of `docs/audit-storage.md`, by the command `docs/install.md` gives, and the earlier release
 * starts again with the saved work and the audit events, and applies
 * no grant, role or hidden type. Upgrading a second time needs the hidden types back in the mapping file.
 *
 * It does nothing unless `NEBURYX_SIGN_IN_UPGRADE_FROM` names the previous published image with its tag (for example
 * `ghcr.io/neburyx/neburyx:0.2.2`), whose compose file and demo mapping are read from the git tag of that version. The
 * image is pulled only when it is not on the machine. It is run once per release. The graph is the synthetic banking
 * demo, added to the operator's folder by a compose override file.
 */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { entityViewKey } from '@neburyx/contracts';
import { totpCode, totpStepAt } from '@neburyx/ee-auth/testing';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { docker, dockerOk, dockerStream } from '../image/docker.js';
import { loadMappingFile } from '../mapping/load.js';
import { auditRollbackCommand, auditRollbackScript } from '../testing/audit-rollback.js';
import { cookieOf, fromBase32, inviteLink, joinAndSignIn, Operator, sender, signIn, type Joined, type Person, type Reply, type Role, type Send } from '../testing/compose-operator.js';
import { identityBlock } from '../testing/identity-guide.js';
import { planImages } from './image-plan.js';
import { freePort, repository } from './stack.js';
import { compareSavedWork, keeps, splitReference, type SavedWork } from './upgrade-saved-work.js';

const FROM = process.env['NEBURYX_SIGN_IN_UPGRADE_FROM'];
const ownTag = `u-${randomBytes(3).toString('hex')}`;
const images = planImages(process.env, { image: 'neburyx-upgrade-signin-test', tag: ownTag, loader: `neburyx-upgrade-signin-loader-test:${ownTag}` });
/** The name the stack's two images go by, so that the operator changes the tag alone. */
const STACK_IMAGE = `neburyx-upgrade-signin-${randomBytes(3).toString('hex')}`;
const NEXT = 'next';
const TEST_TIMEOUT_MS = 2_400_000;
const SEAL_WAIT_MS = 600_000;
const PACK_MAPPING = 'domain-packs/banking-fraud/neburyx.yaml';
const SIGNING_KEY = 'config/signing-key.pem';

const operators: Operator[] = [];
const madeTags: string[] = [];

interface Ref {
  readonly sourceId: string;
  readonly entityType: string;
  readonly stableId: string;
}

interface Client {
  get(path: string): Promise<Reply>;
  post(path: string, body?: unknown, headers?: Readonly<Record<string, string>>): Promise<Reply>;
  put(path: string, body: unknown, headers: Readonly<Record<string, string>>): Promise<Reply>;
}

interface Member extends Person {
  readonly role: Role;
  readonly anchor: Ref;
  joined: Joined;
  /** The last code step used, which is not taken again. */
  step: number;
  client: Client;
  investigationId: string;
  saved: SavedWork;
}

/** What the run knows of the installation and of the synthetic graph. */
interface Installation {
  readonly operator: Operator;
  readonly send: Send;
  readonly origin: URL;
  readonly sourceId: string;
  /** The type every person anchors on, its personal-data keys, a relationship type that ends on it, and the types joined to it, all read from the mapping. */
  readonly anchorType: string;
  readonly personalKeys: readonly string[];
  readonly relationshipType: string;
  readonly neighborTypes: readonly string[];
  /** The type at the other end of `relationshipType`, which no other relationship type joins to the anchor type. */
  readonly onlyThroughIt: string;
  /** The mapping as the operator has it, with no rule that hides a type. */
  readonly mapping: string;
}

const json = <T>(reply: Reply): T => JSON.parse(reply.body) as T;

function expectStatus(reply: Reply, status: number): Reply {
  expect(reply.status, reply.body).toBe(status);
  return reply;
}

/** The values the answer gives for the properties named, wherever in it they are. */
function valuesOf(value: unknown, keys: readonly string[]): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => valuesOf(item, keys));
  if (typeof value !== 'object' || value === null) return [];
  const record = value as { readonly key?: unknown; readonly value?: unknown };
  const own = typeof record.key === 'string' && keys.includes(record.key) && typeof record.value === 'string' ? [record.value] : [];
  return [...own, ...Object.values(value).flatMap((item) => valuesOf(item, keys))];
}

const entityPath = (ref: Ref): string => `/v1/entities/${ref.sourceId}/${ref.entityType}/${ref.stableId}`;

/** The requests of a signed-in person as the web app sends them: the session, its proof and, on a write, the origin and a request key. */
async function clientOf(send: Send, origin: URL, session: string): Promise<Client> {
  const me = expectStatus(await send('/v1/me', { headers: { cookie: session } }), 200);
  const proof = String(me.headers['x-neburyx-proof']);
  const write = (method: 'POST' | 'PUT', path: string, body: unknown, headers: Readonly<Record<string, string>>) =>
    send(path, { method, body, headers: { cookie: session, origin: origin.origin, 'x-neburyx-proof': proof, 'idempotency-key': randomBytes(16).toString('hex'), ...headers } });
  return {
    get: (path) => send(path, { headers: { cookie: session, 'x-neburyx-proof': proof } }),
    post: (path, body, headers = {}) => write('POST', path, body, headers),
    put: (path, body, headers) => write('PUT', path, body, headers),
  };
}

async function codeSignIn({ send, origin }: Installation, member: Member): Promise<{ reply: Reply; used: number }> {
  await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThanOrEqual(member.step), { timeout: 90_000, interval: 1_000 });
  let used = member.step;
  const reply = await signIn(send, origin, member, () => {
    used = Math.max(totpStepAt(new Date()), member.step + 1);
    return totpCode(fromBase32(member.joined.key), used);
  });
  return { reply, used };
}

async function signInAgain(installation: Installation, member: Member): Promise<void> {
  const { reply, used } = await codeSignIn(installation, member);
  expectStatus(reply, 204);
  member.step = used;
  member.client = await clientOf(installation.send, installation.origin, cookieOf(reply, 'nbx_session'));
}

async function expectKeptOut(installation: Installation, member: Member): Promise<void> {
  const { reply } = await codeSignIn(installation, member);
  expect(json<{ error: { details?: { reason?: string } } }>(expectStatus(reply, 400)).error.details?.reason).toBe('sign-in-failed');
}

/** The command of the sign-in guide that invites a person, for this person and role. */
const inviteCommand = (person: Person, role: Role): string => identityBlock('invite').replace('Jordan Example', person.displayName).replace('jordan.example', person.name).replace('--role administrator', `--role ${role}`);

async function readSavedWork(member: Member): Promise<SavedWork> {
  const record = json<{ investigation: Record<string, unknown>; draft: Record<string, unknown> }>(expectStatus(await member.client.get(`/v1/investigations/${member.investigationId}`), 200));
  const views = json<{ items: Record<string, unknown>[] }>(expectStatus(await member.client.get(`/v1/investigations/${member.investigationId}/views`), 200));
  return { investigation: { ok: true, value: record.investigation }, draft: { ok: true, value: record.draft }, views: { ok: true, value: views.items } };
}

const viewsById = ({ views }: SavedWork): Readonly<Record<string, unknown>>[] => (views.ok ? [...views.value].sort((one, other) => String(one['id']).localeCompare(String(other['id']))) : []);

/** Opens an investigation on the person's anchor, writes a note in its draft and saves a named view. */
async function saveWork(member: Member): Promise<void> {
  const opened = expectStatus(await member.client.post('/v1/investigations', { sourceId: member.anchor.sourceId, entity: member.anchor, caseRef: `CASE-${member.name}`, mask: false }), 201);
  member.investigationId = json<{ investigation: { id: string } }>(opened).investigation.id;
  const path = `/v1/investigations/${member.investigationId}`;
  const { draft } = json<{ draft: { version: number; layout: unknown; queryContext: unknown } }>(expectStatus(await member.client.get(path), 200));
  const saved = expectStatus(await member.client.put(`${path}/draft`, { layout: draft.layout, queryContext: draft.queryContext, notes: 'A note saved before the upgrade.' }, { 'if-match': `"${draft.version}"` }), 200);
  expectStatus(await member.client.post(`${path}/views`, { name: 'Before the upgrade', notes: 'A view saved before the upgrade.' }, { 'if-match': `"${json<{ version: number }>(saved).version}"` }), 201);
  member.saved = await readSavedWork(member);
}

async function saveView(member: Member, name: string): Promise<Reply> {
  const path = `/v1/investigations/${member.investigationId}`;
  const { draft } = json<{ draft: { version: number } }>(expectStatus(await member.client.get(path), 200));
  return member.client.post(`${path}/views`, { name, notes: 'A view saved after the upgrade.' }, { 'if-match': `"${draft.version}"` });
}

const exportRequest = (member: Member) => ({ kind: 'view', format: 'json', entities: [member.anchor], mask: false });

/** A file of the person's anchor, asked for with its values, ready to download as soon as it is answered. */
async function makeExport(member: Member): Promise<string> {
  const made = expectStatus(await member.client.post(`/v1/investigations/${member.investigationId}/exports`, exportRequest(member)), 201);
  const { id, status } = json<{ id: string; status: string }>(made);
  expect(status).toBe('ready');
  return id;
}

const download = (member: Member, id: string, query = ''): Promise<Reply> => member.client.get(`/v1/exports/${id}/download${query}`);

/** The code of a refusal, or the reason it gives. */
const refusalOf = (reply: Reply): { code: string; details?: { reason?: string } } => json<{ error: { code: string; details?: { reason?: string } } }>(reply).error;

const storedFiles = async (operator: Operator): Promise<string> => operator.answer('docker compose exec -T api ls -1 /data/exports');

const psql = async (operator: Operator, query: string): Promise<string[]> => (await operator.answer(`docker compose exec -T db psql -U neburyx_migrate -d neburyx -v ON_ERROR_STOP=1 -Atc "${query}"`)).split('\n').filter((line) => line !== '');

/** One line per audit event: its id and a digest of the columns the way back copies, so that a lost or changed value shows. */
const eventRows = (operator: Operator): Promise<string[]> => psql(operator, 'SELECT id, md5(ROW(id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)::text) FROM audit_events ORDER BY id');

async function expectReady({ send }: Installation): Promise<void> {
  const ready = expectStatus(await send('/readyz'), 200);
  expect(json<unknown>(ready)).toMatchObject({ checks: { auditAppend: 'ok' } });
}

const releasedFile = (version: string, path: string): string => execFileSync('git', ['show', `v${version}:${path}`], { cwd: repository }).toString();

const composeOverride = (loader: string): string => `services:
  demo-banking-graph:
    image: neo4j:5.26
    restart: unless-stopped
    environment:
      NEO4J_AUTH: neo4j/\${DEMO_NEO4J_PASSWORD}
      DEMO_NEO4J_PASSWORD: \${DEMO_NEO4J_PASSWORD}
      NEO4J_server_memory_heap_initial__size: 1g
      NEO4J_server_memory_heap_max__size: 1g
      NEO4J_server_memory_pagecache_size: 256m
    healthcheck:
      test:
        - CMD-SHELL
        - >-
          wget -q -O- --header "Authorization: Basic $$(printf 'neo4j:%s' "$$DEMO_NEO4J_PASSWORD" | base64 -w0)"
          --header "Content-Type: application/json" --post-data '{"statements":[{"statement":"RETURN 1"}]}'
          http://127.0.0.1:7474/db/neo4j/tx/commit | grep -q '"errors":\\[\\]'
      start_period: 60s
      interval: 3s
      timeout: 10s
      retries: 60

  load-demo:
    image: ${loader}
    profiles: [load]
    restart: "no"
    command: ["build", "--pack", "banking-fraud", "--reset"]
    environment:
      DEMO_NEO4J_USER: neo4j
      DEMO_NEO4J_PASSWORD: \${DEMO_NEO4J_PASSWORD}
    depends_on:
      demo-banking-graph:
        condition: service_healthy
`;

/** The operator's folder of the earlier release, with sign-in on and the demo graph, started. */
async function installPrevious(version: string): Promise<Installation> {
  const port = await freePort();
  const origin = new URL(`http://localhost:${port}`);
  const graphPassword = randomBytes(12).toString('hex');
  const totpKey = randomBytes(32).toString('base64');
  const operator = new Operator({ NEBURYX_IMAGE: STACK_IMAGE, NEBURYX_TAG: version, NEBURYX_PORT: String(port), DEMO_NEO4J_PASSWORD: graphPassword }, [graphPassword, totpKey]);
  operators.push(operator);
  operator.write('compose.yaml', releasedFile(version, 'deploy/compose/compose.yaml'));
  operator.write('initdb/10-roles.sql', releasedFile(version, 'deploy/compose/initdb/10-roles.sql'));
  operator.write('compose.override.yaml', composeOverride(images.loader));
  operator.write('source.env', `NEBURYX_TOTP_KEY=${totpKey}\nDEMO_NEO4J_USER=neo4j\nDEMO_NEO4J_PASSWORD=${graphPassword}\n`, 0o600);

  const packText = releasedFile(version, PACK_MAPPING);
  operator.write('config/neburyx.yaml', packText);
  const source = loadMappingFile(join(operator.folder, 'config/neburyx.yaml')).sources[0];
  const anchorType = source?.entities.find((entity) => entity.pii.length > 0);
  const relationship = source?.relationships.find((found) => found.to === anchorType?.type);
  if (source === undefined || anchorType === undefined || relationship === undefined) throw new Error('the demo mapping has no source, no type with personal data or no relationship that ends on it');
  const joining = (other: string) => source.relationships.filter((found) => (found.from === anchorType.type && found.to === other) || (found.to === anchorType.type && found.from === other));
  const neighborTypes = source.entities.map((entity) => entity.type).filter((type) => joining(type).length > 0);
  if (joining(relationship.from).length !== 1) throw new Error('more than one relationship type joins the two types');
  const mapping = `${packText}\n${identityBlock('mapping-loopback').replace('http://localhost:8080', origin.origin)}\n`;
  operator.write('config/neburyx.yaml', mapping);

  await operator.run('docker compose --profile load run --rm load-demo');
  await operator.run('docker compose up --wait');
  return {
    operator,
    send: sender(origin, port),
    origin,
    sourceId: source.id,
    neighborTypes,
    onlyThroughIt: relationship.from,
    anchorType: anchorType.type,
    personalKeys: anchorType.pii,
    relationshipType: relationship.type,
    mapping,
  };
}

async function joinPerson(installation: Installation, person: Person, role: Role, stableId: string): Promise<Member> {
  const { operator, send, origin, sourceId, anchorType } = installation;
  const link = inviteLink(await operator.run(inviteCommand(person, role)));
  const joined = await joinAndSignIn(send, origin, link, person, role, z.object({ principal: z.object({ id: z.string() }) }));
  const anchor = { sourceId, entityType: anchorType, stableId };
  return { ...person, role, anchor, joined, step: joined.step, client: await clientOf(send, origin, joined.session), investigationId: '', saved: { investigation: { ok: false, error: '' }, draft: { ok: false, error: '' }, views: { ok: false, error: '' } } };
}

interface PersonalData {
  /** The raw values of the first anchor's personal-data properties, as the earlier release showed them. */
  readonly values: readonly string[];
  /** The one of them the earlier release finds records by. */
  readonly searchable: string;
}

const searchFor = (member: Member, text: string, mask = false): Promise<Reply> => member.client.post('/v1/search/entities', { sourceId: member.anchor.sourceId, text, mask });

/** The stable ids of the records a search gives as exact matches. */
const exactMatches = async (member: Member, text: string, mask = false): Promise<string[]> => json<{ exact: { ref: Ref }[] }>(expectStatus(await searchFor(member, text, mask), 200)).exact.map((node) => node.ref.stableId);

async function personalDataOf({ personalKeys }: Installation, member: Member): Promise<PersonalData> {
  const read = expectStatus(await member.client.get(entityPath(member.anchor)), 200);
  const values = [...new Set(valuesOf(json<unknown>(read), personalKeys))];
  expect(values.length, 'the earlier release shows the personal data').toBeGreaterThan(0);
  for (const value of values) {
    if ((await exactMatches(member, value)).length > 0) return { values, searchable: value };
  }
  throw new Error('the earlier release finds nothing by the personal data of the anchor');
}

const expectNoPersonalData = (reply: Reply, { values }: PersonalData): void => {
  for (const value of values) expect(reply.body).not.toContain(value);
};

/** The properties of the answer under the keys named, wherever in it they are. */
function propertiesOf(value: unknown, keys: readonly string[]): { readonly masked?: unknown }[] {
  if (typeof value !== 'object' || value === null) return [];
  const record = value as { readonly key?: unknown; readonly masked?: unknown };
  const own = typeof record.key === 'string' && keys.includes(record.key) ? [record] : [];
  return [...own, ...Object.values(value).flatMap((item) => propertiesOf(item, keys))];
}

/** The answer holds personal properties, every one of them masked, and none of the values given. */
function expectMasked({ personalKeys }: Installation, reply: Reply, data: PersonalData): void {
  expectStatus(reply, 200);
  const personal = propertiesOf(json<unknown>(reply), personalKeys);
  expect(personal.length).toBeGreaterThan(0);
  expect(personal.filter((property) => property.masked !== true)).toEqual([]);
  expectNoPersonalData(reply, data);
}

function expectMaskedAnchor(installation: Installation, reply: Reply, anchor: Ref, data: PersonalData): void {
  expectMasked(installation, reply, data);
  expect(reply.body).toContain(anchor.stableId);
}

/** The answer holds the anchor's values of personal data, none of them masked. */
function expectShown({ personalKeys }: Installation, reply: Reply, data: PersonalData): void {
  expectStatus(reply, 200);
  expect(propertiesOf(json<unknown>(reply), personalKeys).filter((property) => property.masked === true)).toEqual([]);
  for (const value of data.values) expect(reply.body).toContain(value);
}

/** The roles of the people recorded as having been shown values with masking off. */
const shownTo = (operator: Operator): Promise<string[]> => psql(operator, "SELECT DISTINCT actor_role FROM audit_events WHERE action = 'sensitive.access' AND result = 'success' ORDER BY 1");

/** The events that record a person of a role being shown values. */
const revealsBy = async (operator: Operator, role: Role): Promise<number> => Number((await psql(operator, `SELECT count(*) FROM audit_events WHERE action = 'sensitive.access' AND result = 'success' AND actor_role = '${role}'`))[0]);

/** What a request that asks for values gets: the values, recorded, where the person may turn masking off, and masked data otherwise. */
async function expectAsked(installation: Installation, member: Member, first: Ref, data: PersonalData, mayReveal: boolean): Promise<void> {
  const before = await revealsBy(installation.operator, member.role);
  const asked = await member.client.get(`${entityPath(first)}?mask=false`);
  expect(await revealsBy(installation.operator, member.role), `the reveals recorded for the ${member.role}`).toBe(before + (mayReveal ? 1 : 0));
  if (mayReveal) expectShown(installation, asked, data);
  else expectMaskedAnchor(installation, asked, first, data);
  const found = await exactMatches(member, data.searchable);
  const what = `what the ${member.role} finds by a personal value`;
  if (mayReveal) expect(found, what).toContain(first.stableId);
  else expect(found, what).toEqual([]);
}

/** The sensitive-properties grant lets an Investigator turn masking off; a Viewer who holds it still cannot. */
async function expectSensitiveGrant(installation: Installation, [first, data]: readonly [Ref, PersonalData], investigator: Member, viewer: Member): Promise<void> {
  const { operator, sourceId } = installation;
  for (const member of [investigator, viewer]) await operator.run(`docker compose run --rm --no-deps api grant --sensitive ${member.name} ${sourceId}`);
  await expectAsked(installation, investigator, first, data, true);
  await expectAsked(installation, viewer, first, data, false);
  expectMaskedAnchor(installation, await investigator.client.get(entityPath(first)), first, data);
  expect(await shownTo(operator)).toEqual(['administrator', 'investigator']);
}

/** The steps of an upgrade: what is set before, the api stopped, the new compose file, the tag, and the stack up. */
async function upgrade(installation: Installation): Promise<string> {
  const { operator } = installation;
  const keys = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  operator.write(SIGNING_KEY, keys.privateKey, 0o600);
  if (process.platform === 'linux') await dockerOk(['run', '--rm', '--user', '0', '--entrypoint', 'chown', '-v', `${join(operator.folder, 'config')}:/keys`, `${STACK_IMAGE}:${NEXT}`, '1000:1000', '/keys/signing-key.pem']);
  operator.write('source.env', `${operator.read('source.env').toString()}NEBURYX_EVIDENCE_SIGNING_KEY_FILE=/etc/neburyx/signing-key.pem\n`, 0o600);
  operator.set('NEBURYX_AUDIT_RETENTION_DAYS', '400');

  await operator.run('docker compose stop api');
  operator.write('compose.yaml', operator.shipped('compose.yaml'));
  operator.set('NEBURYX_TAG', NEXT);
  await operator.run('docker compose up --wait');
  await expectReady(installation);
  expect(await operator.answer('docker compose exec -T api printenv NEBURYX_AUDIT_RETENTION_DAYS')).toBe('400');
  return keys.publicKey;
}

async function expectNothingWithoutGrant(installation: Installation, members: readonly Member[]): Promise<void> {
  for (const member of members) {
    await signInAgain(installation, member);
    expect(json<{ items: unknown[] }>(expectStatus(await member.client.get('/v1/sources'), 200)).items, member.role).toEqual([]);
    expectStatus(await member.client.get(entityPath(member.anchor)), 404);
    expectStatus(await searchFor(member, member.anchor.stableId), 404);
    expect(json<{ items: unknown[] }>(expectStatus(await member.client.get('/v1/investigations'), 200)).items, member.role).toEqual([]);
    expectStatus(await member.client.get(`/v1/investigations/${member.investigationId}`), 404);
  }
}

const expandOf = (member: Member, anchor: Ref, neighborTypes: readonly string[]): Promise<Reply> =>
  member.client.post('/v1/graph/expand', { sourceId: anchor.sourceId, ref: { entityType: anchor.entityType, stableId: anchor.stableId }, neighborTypes });

const edgeTypes = (reply: Reply): string[] => json<{ edges: { type: string }[] }>(reply).edges.map((edge) => edge.type);

interface Catalogue {
  readonly presets: readonly { readonly id: string; readonly template: string; readonly bind: { readonly anchor?: string } }[];
  readonly builtInDefinitions: readonly { readonly definition: unknown }[];
}

const catalogueOf = async (member: Member): Promise<Catalogue> => json<Catalogue>(expectStatus(await member.client.get(`/v1/templates?sourceId=${member.anchor.sourceId}`), 200));

/** Runs the mapping's pattern that follows relationships from a record of the anchor's type to others. */
async function runPreset(member: Member, { sourceId, entityType, stableId }: Ref): Promise<Reply> {
  const preset = (await catalogueOf(member)).presets.find((found) => found.template === 'linked-entities' && found.bind.anchor === entityType);
  return member.client.post(`/v1/templates/${preset?.id ?? ''}/run`, { sourceId, params: { ref: { entityType, stableId } } });
}

async function savePattern(member: Member): Promise<Reply> {
  const { definition } = (await catalogueOf(member)).builtInDefinitions[0] ?? {};
  return member.client.post('/v1/patterns', { sourceId: member.anchor.sourceId, kind: 'definition', name: `Saved by the ${member.role}`, definition });
}

const startAgentRun = (member: Member): Promise<Reply> => member.client.post(`/v1/agent/investigations/${member.investigationId}/runs`, { sourceId: member.anchor.sourceId, selection: [entityViewKey(member.anchor)], mask: true });

/** What every role reads of a granted source: its own saved work as it was, the graph with the personal data masked unless it may ask for values, and a pattern run. */
async function expectReads(installation: Installation, member: Member, first: Ref, data: PersonalData): Promise<void> {
  expect(json<{ items: { id: string }[] }>(expectStatus(await member.client.get('/v1/sources'), 200)).items.map((item) => item.id), member.role).toEqual([installation.sourceId]);
  expect(compareSavedWork(member.saved, await readSavedWork(member)), member.role).toEqual([]);
  expectMaskedAnchor(installation, await member.client.get(entityPath(first)), first, data);
  expectMasked(installation, await expandOf(member, first, installation.neighborTypes), data);
  expect(await exactMatches(member, first.stableId)).toContain(first.stableId);
  expect(await exactMatches(member, data.searchable, true), 'a masked property is not searched').toEqual([]);
  await expectAsked(installation, member, first, data, member.role === 'administrator');
  expectMasked(installation, await runPreset(member, first), data);
}

async function expectRoles(installation: Installation, [admin, adminData]: readonly [Member, PersonalData], [investigator, investigatorData]: readonly [Member, PersonalData], viewer: Member): Promise<void> {
  for (const member of [admin, investigator, viewer]) await expectReads(installation, member, admin.anchor, adminData);

  for (const [member, data] of [[admin, adminData], [investigator, investigatorData]] as const) {
    expectStatus(await saveView(member, 'After the upgrade'), 201);
    member.saved = await readSavedWork(member);
    expectStatus(await savePattern(member), 201);
    const made = await makeExport(member);
    // of a file that holds values, the details are answered to no request, and the bytes only to a download that asks for the values
    if (member.role === 'administrator') {
      for (const reply of [await member.client.get(`/v1/exports/${made}`), await download(member, made)]) expect(refusalOf(expectStatus(reply, 403)).details?.reason).toBe('access-changed');
    }
    const file = expectStatus(await download(member, made, member.role === 'administrator' ? '?mask=false' : ''), 200);
    expect(file.body).toContain(member.anchor.stableId);
    if (member.role === 'administrator') expect(file.body, 'the Administrator asked for the values').toContain(data.searchable);
    else expectNoPersonalData(file, data);
    const run = await startAgentRun(member);
    expect(run.status, run.body).toBeLessThan(300);
  }
  expectStatus(await admin.client.get('/v1/investigations?oversight=true'), 200);
  expectStatus(await investigator.client.get('/v1/investigations?oversight=true'), 403);

  expectStatus(await viewer.client.post('/v1/investigations', { sourceId: installation.sourceId, entity: viewer.anchor, caseRef: 'CASE-viewer', mask: true }), 403);
  expectStatus(await saveView(viewer, 'By a Viewer'), 403);
  expectStatus(await savePattern(viewer), 403);
  expectStatus(await viewer.client.post(`/v1/investigations/${viewer.investigationId}/exports`, exportRequest(viewer)), 403);
  expectStatus(await startAgentRun(viewer), 403);
  expect(await shownTo(installation.operator), 'nobody else has been shown a value').toEqual(['administrator']);
}

/** A file the earlier release made is refused at its first download, which deletes it. */
async function expectOldFileRefused(operator: Operator, member: Member, id: string): Promise<void> {
  expect(await storedFiles(operator)).toContain(id);
  expect(refusalOf(expectStatus(await download(member, id), 403)).details?.reason).toBe('access-changed');
  expect(await storedFiles(operator)).not.toContain(id);
}

/** Records a rule that hides a type and checks what each role then reads; returns the mapping file that holds the rule. */
async function expectHiddenTypes(installation: Installation, admin: Member, investigator: Member, viewer: Member): Promise<string> {
  const { operator, mapping, relationshipType, anchorType, neighborTypes, onlyThroughIt } = installation;
  const rules = `    hidden_types:\n      viewer:\n        relationships: [${relationshipType}]\n      investigator:\n        entities: [${anchorType}]\n`;
  const hiding = mapping.replace(/^( {2}- id: .*\n)/m, `$1${rules}`);
  expect(hiding).not.toBe(mapping);
  expectStatus(await viewer.client.get(entityPath(admin.anchor)), 200);
  expect(edgeTypes(expectStatus(await expandOf(viewer, admin.anchor, [onlyThroughIt]), 200)), 'shown before the rule').toContain(relationshipType);
  operator.write('config/neburyx.yaml', hiding);
  expect(await operator.answer('docker compose run --rm --no-deps api type-rules')).toContain('the file is not what is recorded');
  await operator.run('docker compose run --rm --no-deps api type-rules record');
  expect(await operator.answer('docker compose run --rm --no-deps api type-rules')).toContain('the file is what is recorded');
  expect((await viewer.client.get(entityPath(admin.anchor))).status, 'not served between the record and the restart').toBeGreaterThanOrEqual(400);
  await operator.run('docker compose up --wait --force-recreate api');

  // nothing the Viewer sees joins the two types any more, so asking for that type alone is a request for no relationship
  expectStatus(await expandOf(viewer, admin.anchor, [onlyThroughIt]), 400);
  const others = expectStatus(await expandOf(viewer, admin.anchor, neighborTypes.filter((type) => type !== onlyThroughIt)), 200);
  expect(edgeTypes(others)).not.toContain(relationshipType);
  expect(edgeTypes(expectStatus(await expandOf(admin, admin.anchor, [onlyThroughIt]), 200))).toContain(relationshipType);
  expectStatus(await investigator.client.get(entityPath(admin.anchor)), 404);
  return hiding;
}

/** The way back, in the order of the steps: those who may not see everything kept out, the api stopped, the script, the mapping, the old file and tag. */
async function goBack(installation: Installation, version: string, keptOut: Member, kept: Member): Promise<string[]> {
  const { operator, mapping, send, sourceId } = installation;
  await operator.run(`docker compose run --rm --no-deps api admin disable ${keptOut.name}`);
  await operator.run('docker compose stop api');
  operator.write('audit-rollback.sql', auditRollbackScript());
  const before = await eventRows(operator);
  expect(before.length).toBeGreaterThan(0);
  const command = auditRollbackCommand();
  expect(await operator.answer(command), 'the output ends as the guide says').toMatch(/\nCOMMIT$/u);
  await expect(operator.run(command), 'a second run stops, as the guide says').rejects.toThrow('there is nothing to roll back');
  expect(await eventRows(operator), 'the script keeps every event').toEqual(before);
  await expect(operator.run(`docker compose run --rm --no-deps api admin disable ${kept.name}`), 'this release records no disable once the script has run').rejects.toThrow();
  operator.write('compose.yaml', releasedFile(version, 'deploy/compose/compose.yaml'));
  operator.set('NEBURYX_TAG', version);
  await expect(operator.run(`docker compose run --rm --no-deps api test-source --name ${sourceId}`), 'the earlier release refuses a file that hides a type').rejects.toThrow('hidden_types');
  operator.write('config/neburyx.yaml', mapping);
  await operator.run('docker compose up --wait');
  expect(json<unknown>(expectStatus(await send('/readyz'), 200))).toMatchObject({ checks: { database: 'ok', migrations: 'ok' } });
  return before;
}

/** Upgrading a second time: the record of hidden types is still there, so the API starts only once the file hides them again. */
async function upgradeAgain(installation: Installation, hiding: string): Promise<void> {
  const { operator } = installation;
  const events = await eventRows(operator);
  await operator.run('docker compose stop api');
  operator.write('compose.yaml', operator.shipped('compose.yaml'));
  operator.set('NEBURYX_TAG', NEXT);
  await expect(operator.run('docker compose up --wait'), 'the record still hides types').rejects.toThrow('differ from the recorded ones');
  operator.write('config/neburyx.yaml', hiding);
  await operator.run('docker compose up --wait');
  await expectReady(installation);
  expect(await eventRows(operator), 'the events of both releases are kept').toEqual(expect.arrayContaining(events));
}

describe.skipIf(FROM === undefined)('upgrading an installation that has sign-in on, and going back', () => {
  const reference = FROM ?? '';

  afterAll(async () => {
    try {
      for (const operator of operators) await operator.destroy();
    } finally {
      for (const tag of madeTags) await docker(['rmi', '-f', tag]);
      if (images.built) {
        await docker(['rmi', '-f', `${images.image}:${images.tag}`]);
        await docker(['rmi', '-f', images.loader]);
      }
    }
  });

  it('keeps everyone out until a grant, gives each role its own, and comes back with the saved work and the events', { timeout: TEST_TIMEOUT_MS }, async () => {
    const version = splitReference(reference).tag;
    if ((await docker(['image', 'inspect', '--format', '{{.Id}}', reference])).code !== 0) await dockerOk(['pull', reference]);
    if (images.built) {
      await dockerStream(['build', '-f', 'deploy/docker/Dockerfile', '-t', `${images.image}:${images.tag}`, '.'], repository);
      await dockerStream(['build', '-f', 'deploy/demo/loader.Dockerfile', '-t', images.loader, '.'], repository);
    }
    for (const [from, tag] of [[reference, version], [`${images.image}:${images.tag}`, NEXT]] as const) {
      await dockerOk(['tag', from, `${STACK_IMAGE}:${tag}`]);
      madeTags.push(`${STACK_IMAGE}:${tag}`);
    }

    const installation = await installPrevious(version);
    const { operator } = installation;
    const admin = await joinPerson(installation, { name: 'jordan.example', displayName: 'Jordan Example' }, 'administrator', 'AC-0000001');
    const investigator = await joinPerson(installation, { name: 'alex.example', displayName: 'Alex Example' }, 'investigator', 'AC-0000002');
    const viewer = await joinPerson(installation, { name: 'sam.example', displayName: 'Sam Example' }, 'viewer', 'AC-0000003');
    const members = [admin, investigator, viewer];
    for (const member of members) await saveWork(member);
    const firstSave = admin.saved;
    const data = await personalDataOf(installation, admin);
    const investigatorData = await personalDataOf(installation, investigator);
    const keyed = { 'idempotency-key': randomBytes(16).toString('hex') };
    const repeat = () => admin.client.post(`/v1/investigations/${admin.investigationId}/exports`, exportRequest(admin), keyed);
    expectStatus(await repeat(), 201);
    const downloaded = await makeExport(admin);
    const refusedLater = await makeExport(admin);
    const leftForLater = await makeExport(admin);
    expect(expectStatus(await download(admin, downloaded), 200).body, 'the earlier release writes the value to a file').toContain(data.searchable);
    const eventsBefore = await eventRows(operator);
    expect(eventsBefore.length).toBeGreaterThan(0);

    const publicKey = await upgrade(installation);
    expect(await eventRows(operator), 'the upgrade keeps every event').toEqual(expect.arrayContaining(eventsBefore));
    await expectNothingWithoutGrant(installation, members);

    const ungranted = await operator.answer('docker compose run --rm --no-deps api grants');
    for (const member of members) expect(ungranted).toContain(`  ${member.displayName}  ${member.role}\n  no grants`);
    for (const member of members) await operator.run(`docker compose run --rm --no-deps api grant ${member.name} ${installation.sourceId}`);
    const grants = await operator.answer('docker compose run --rm --no-deps api grants');
    for (const member of members) expect(grants).toContain(`  ${member.displayName}  ${member.role}\n  ${installation.sourceId}`);
    expect(refusalOf(expectStatus(await repeat(), 409)).code, 'a request key of the earlier release').toBe('CONFLICT');
    await expectRoles(installation, [admin, data], [investigator, investigatorData], viewer);
    await expectOldFileRefused(operator, admin, refusedLater);
    await expectSensitiveGrant(installation, [admin.anchor, data], investigator, viewer);

    operator.write('config/signing-public.pem', publicKey);
    await vi.waitFor(() => operator.run('docker compose run --rm --no-deps api verify-audit'), { timeout: SEAL_WAIT_MS, interval: 30_000 });
    expect(await operator.answer('docker compose run --rm --no-deps api verify-audit --public-key /etc/neburyx/signing-public.pem')).toContain('signatures: checked on');
    const madeNow = await makeExport(admin);
    const hiding = await expectHiddenTypes(installation, admin, investigator, viewer);

    // a grant taken away and the Viewer role change nothing for the earlier release
    await operator.run(`docker compose run --rm --no-deps api revoke ${viewer.name} ${installation.sourceId}`);
    const eventsAtTheEnd = await goBack(installation, version, investigator, viewer);
    await signInAgain(installation, admin);
    await signInAgain(installation, viewer);
    await expectKeptOut(installation, investigator);
    const onEarlier = await readSavedWork(admin);
    expect(compareSavedWork(admin.saved, onEarlier).filter((difference) => !difference.startsWith('named view')), 'the saved work of the Administrator').toEqual([]);
    const views = viewsById(onEarlier);
    expect(views.map((view) => view['name']).sort()).toEqual(['After the upgrade', 'Before the upgrade']);
    // every field the earlier release answers is what this release answered, and the view it saved itself is as it was
    expect(keeps(views, viewsById(admin.saved))).toBe(true);
    expect(views).toEqual(expect.arrayContaining(viewsById(firstSave)));
    for (const member of [admin, viewer]) {
      const shown = expectStatus(await member.client.get(entityPath(admin.anchor)), 200);
      expect(valuesOf(json<unknown>(shown), installation.personalKeys), `the earlier release shows the value to the ${member.role}`).toContain(data.searchable);
    }
    expect(edgeTypes(expectStatus(await expandOf(viewer, admin.anchor, [installation.onlyThroughIt]), 200)), 'the rule is not applied').toContain(installation.relationshipType);
    expectStatus(await saveView(viewer, 'By a Viewer on the earlier release'), 201);
    expectStatus(await download(viewer, await makeExport(viewer)), 200);
    expect(await eventRows(operator)).toEqual(expect.arrayContaining(eventsAtTheEnd));
    expectStatus(await download(admin, leftForLater), 200);
    expect(await storedFiles(operator)).toContain(madeNow);
    expect(refusalOf(expectStatus(await download(admin, madeNow), 403)).details?.reason).toBe('access-changed');
    expect(await storedFiles(operator)).not.toContain(madeNow);
    await upgradeAgain(installation, hiding);
  });
});
