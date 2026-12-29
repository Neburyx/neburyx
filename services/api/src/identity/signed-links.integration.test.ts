import { randomBytes } from 'node:crypto';
import { errorResponseSchema, linkCheckResponseSchema, openInvestigationResponseSchema } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { LINKS_WITHOUT_MODE_MESSAGE } from './mode.js';
import { MODES, useInstallations, type Installation, type Mode, type Session } from '../testing/installation.js';
import { signatureOf } from '../testing/signed-link.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const VARIABLE = 'NEBURYX_TEST_LINK_SECRET';
const SECRET = randomBytes(32);
const VERIFY = '/v1/auth/links/verify';
const PARTS = { sourceId: 'demo', entityType: 'widget', stableId: 'LINKED-9q7', caseRef: 'REF-4e1' };

const inAnHour = (): string => String(Math.floor(Date.now() / 1000) + 3600);
const anHourAgo = (): string => String(Math.floor(Date.now() / 1000) - 3600);

function signed(expires = inAnHour(), secret = SECRET, of: typeof PARTS = PARTS) {
  const parts = { ...of, expires };
  return { ...parts, signature: signatureOf(parts, secret) };
}

const installed = (mode: Mode) => install(mode, { links: { secret_env: VARIABLE }, env: { [VARIABLE]: SECRET.toString('base64') } });

const check = (installation: Installation, session: Session | undefined, payload: object, headers?: Readonly<Record<string, string>>) =>
  installation.call(session, { method: 'POST', url: VERIFY, payload, ...(headers === undefined ? {} : { headers }) });

async function outcomeOf(installation: Installation, session: Session, payload: object): Promise<string> {
  const answer = await check(installation, session, payload);
  expect(answer.statusCode, answer.body).toBe(200);
  return linkCheckResponseSchema.parse(answer.json()).outcome;
}

const events = (installation: Installation) => installation.sql(`SELECT * FROM audit_events WHERE action = 'link.verify'`);

/** The open a link leads to: the same request whether the link was signed or not. A refusal is told apart by its status and its body without the trace. */
async function openOf(installation: Installation, session: Session, sourceId: string, entityType: string, stableId: string) {
  const answer = await installation.call(session, { method: 'POST', url: '/v1/investigations', payload: { sourceId, entity: { sourceId, entityType, stableId } } });
  const { error } = errorResponseSchema.safeParse(answer.json()).data ?? {};
  return { traceId: String(answer.headers['x-trace-id']), answered: [answer.statusCode, error?.code, error?.message] };
}

const loadsRecorded = (installation: Installation, traceId: string) =>
  installation.sql(`SELECT result, source_id, resource_ref FROM audit_events WHERE action = 'entity.load' AND trace_id = $1`, [traceId]);

describe.each(MODES)('the check of a signed link, %s', (mode) => {
  it('accepts a genuine link, calls an expired one expired, and answers every changed or foreign one the same way', async () => {
    const installation = await installed(mode);
    const person = await installation.signIn(installation.people.first);
    const genuine = signed();
    expect(await outcomeOf(installation, person, genuine)).toBe('accepted');
    expect(await outcomeOf(installation, person, {})).toBe('accepted');
    expect(await outcomeOf(installation, person, signed(anHourAgo()))).toBe('expired');

    const { caseRef: _caseRef, ...withoutCaseRef } = genuine;
    const { signature: _signature, ...withoutSignature } = genuine;
    const { expires: _expires, ...withoutExpiry } = genuine;
    const refused = [
      { ...genuine, sourceId: 'second' },
      { ...genuine, entityType: 'gizmo' },
      { ...genuine, stableId: 'LINKED-9q8' },
      { ...genuine, caseRef: 'REF-4e2' },
      { ...genuine, expires: String(Number(genuine.expires) + 1) },
      { ...genuine, signature: signatureOf({ ...PARTS, stableId: 'other', expires: genuine.expires }, SECRET) },
      withoutCaseRef,
      withoutSignature,
      withoutExpiry,
      signed(inAnHour(), randomBytes(32)),
      // forged and past its expiry: not told apart from any other forgery
      signed(anHourAgo(), randomBytes(32)),
    ];
    const bodies = new Set<string>();
    for (const payload of refused) {
      const answer = await check(installation, person, payload);
      expect(answer.statusCode, answer.body).toBe(200);
      bodies.add(answer.body);
    }
    expect([...bodies]).toEqual(['{"outcome":"not-valid"}']);
  });

  it('reads no source, records one event per check with the outcome alone, and writes no part of a link to a log or an event', async () => {
    const installation = await installed(mode);
    const person = await installation.signIn(installation.people.first);
    const readBefore = installation.executor.calls.length;
    const genuine = signed();
    const forged = signed(inAnHour(), randomBytes(32));
    const expired = signed(anHourAgo());
    // each check is told from the others by the trace of its request: queued events are written in no promised order
    const traces: string[] = [];
    for (const payload of [genuine, forged, expired, {}]) {
      const answer = await check(installation, person, payload);
      expect(answer.statusCode, answer.body).toBe(200);
      traces.push(String(answer.headers['x-trace-id']));
    }

    await vi.waitFor(async () => expect(await events(installation)).toHaveLength(4));
    const written = await events(installation);
    const of = (trace: string) => {
      const event = written.find((candidate) => candidate['trace_id'] === trace);
      return [event?.['actor_id'], event?.['result'], event?.['detail'], event?.['source_id'], event?.['resource_ref']];
    };
    expect(traces.map(of)).toEqual([
      [person.userId, 'success', { link: { outcome: 'accepted' } }, null, null],
      [person.userId, 'refused', { link: { outcome: 'not-valid' } }, null, null],
      [person.userId, 'refused', { link: { outcome: 'expired' } }, null, null],
      [person.userId, 'success', { link: { outcome: 'accepted' } }, null, null],
    ]);
    expect(installation.executor.calls).toHaveLength(readBefore);

    const held = `${installation.logged()}\n${JSON.stringify(await installation.sql('SELECT * FROM audit_events'))}`;
    for (const value of [PARTS.stableId, PARTS.caseRef, genuine.signature, forged.signature, expired.signature, genuine.expires, SECRET.toString('base64'), SECRET.toString('base64url')]) {
      expect(held).not.toContain(value);
    }
  });

  it('judges nothing for a request with no session, no proof or no role, or one outside its bounds', async () => {
    const installation = await installed(mode);
    const person = await installation.signIn(installation.people.first);
    const genuine = signed();
    const codeOf = async (sent: ReturnType<typeof check>) => {
      const answer = await sent;
      return [answer.statusCode, errorResponseSchema.safeParse(answer.json()).data?.error.code];
    };
    expect(await codeOf(check(installation, undefined, genuine))).toEqual([401, 'UNAUTHENTICATED']);
    expect(await codeOf(check(installation, person, genuine, { 'x-neburyx-proof': 'not-the-proof' }))).toEqual([403, 'ACCESS_DENIED']);
    expect(await codeOf(check(installation, person, genuine, { origin: 'https://elsewhere.example' }))).toEqual([403, 'ACCESS_DENIED']);
    for (const payload of [{ ...genuine, stableId: 's'.repeat(401) }, { ...genuine, sourceId: 's'.repeat(65) }, { ...genuine, caseRef: 'c'.repeat(101) }, { ...genuine, expires: '1'.repeat(17) }, { ...genuine, signature: 'a'.repeat(65) }, { ...genuine, entityType: 't'.repeat(201) }, { ...genuine, other: 1 }, { caseRef: 'REF-4e1' }]) {
      expect(await codeOf(check(installation, person, payload)), JSON.stringify(payload).slice(0, 80)).toEqual([400, 'INVALID_REQUEST']);
    }
    // over the limit of the body, which is refused as any other body outside the request is
    expect(await codeOf(check(installation, person, { ...genuine, stableId: 's'.repeat(9000) }))).toEqual([400, 'INVALID_REQUEST']);
    await installation.sql('UPDATE users SET role = NULL WHERE id = $1', [person.userId]);
    expect(await codeOf(check(installation, person, genuine))).toEqual([403, 'ACCESS_DENIED']);
    expect(await events(installation)).toEqual([]);
  });

  it('accepts an unsigned link with no setting and with the setting off, and refuses it with the setting on', async () => {
    for (const [links, unsigned, genuine] of [
      [{ secret_env: VARIABLE, require_signature: false }, 'accepted', 'accepted'],
      [{ secret_env: VARIABLE, require_signature: true }, 'not-valid', 'accepted'],
      // nothing can verify a signature, so a signed link is refused
      [undefined, 'accepted', 'not-valid'],
    ] as const) {
      const installation = await install(mode, { ...(links === undefined ? {} : { links }), env: { [VARIABLE]: SECRET.toString('base64') } });
      const person = await installation.signIn(installation.people.first);
      expect([await outcomeOf(installation, person, {}), await outcomeOf(installation, person, signed())], JSON.stringify(links) ?? 'no block').toEqual([unsigned, genuine]);
    }
  });

  it('opens the entity for a granted person after an accepted link, with the case reference of the link', async () => {
    const installation = await installed(mode);
    const person = await installation.signIn(installation.people.first);
    const link = signed(inAnHour(), SECRET, { ...PARTS, stableId: 'W-1' });
    expect(await outcomeOf(installation, person, link)).toBe('accepted');
    const answer = await installation.call(person, { method: 'POST', url: '/v1/investigations', payload: { sourceId: link.sourceId, entity: { sourceId: link.sourceId, entityType: link.entityType, stableId: link.stableId }, caseRef: link.caseRef, mask: false } });
    expect(answer.statusCode, answer.body).toBeLessThan(300);
    const opened = openInvestigationResponseSchema.parse(answer.json());
    expect([opened.investigation.sourceId, opened.investigation.caseRef, opened.investigation.startingEntity?.stableId]).toEqual(['demo', link.caseRef, 'W-1']);
  });

  it('gives no access: after an accepted link, a source with no grant or a revoked one answers as an unknown entity does', async () => {
    const installation = await installed(mode);
    const person = await installation.signIn(installation.people.first);
    expect(await outcomeOf(installation, person, signed())).toBe('accepted');
    await installation.sql('DELETE FROM source_grants WHERE user_id = $1', [person.userId]);
    const readBefore = installation.executor.calls.length;
    const unknown = await openOf(installation, person, 'unconfigured', PARTS.entityType, PARTS.stableId);
    // signed, then plain
    for (const link of [signed(), {}]) {
      expect(await outcomeOf(installation, person, link)).toBe('accepted');
      const opened = await openOf(installation, person, PARTS.sourceId, PARTS.entityType, PARTS.stableId);
      expect(opened.answered).toEqual([404, 'NOT_FOUND', unknown.answered[2]]);
      // this refusal's event is queued, so it is written after the answer
      await vi.waitFor(async () => expect(await loadsRecorded(installation, opened.traceId)).toEqual([{ result: 'denied', source_id: PARTS.sourceId, resource_ref: null }]));
    }
    expect(installation.executor.calls).toHaveLength(readBefore);
  });

  it('gives nothing of a type the mapping file hides: after an accepted link the open answers as for a type the mapping does not declare, with no read and a denied event', async () => {
    const installation = await install(mode, { links: { secret_env: VARIABLE }, env: { [VARIABLE]: SECRET.toString('base64') }, declares: { hidden_types: { investigator: { entities: [PARTS.entityType] } } } });
    const person = await installation.signIn(installation.people.first);
    const link = signed();
    expect(await outcomeOf(installation, person, link)).toBe('accepted');
    const readBefore = installation.executor.calls.length;
    const unknown = await openOf(installation, person, link.sourceId, 'unheard', link.stableId);
    const opened = await openOf(installation, person, link.sourceId, link.entityType, link.stableId);
    expect(unknown.answered[0]).toBeGreaterThanOrEqual(400);
    expect(opened.answered).toEqual(unknown.answered);
    expect(installation.executor.calls).toHaveLength(readBefore);
    await vi.waitFor(async () => expect((await loadsRecorded(installation, opened.traceId)).map((event) => event['result'])).toEqual(['denied']));
  });

  it('does not start with links and no usable secret, and says which key without its value', async () => {
    const installation = await install(mode);
    const short = randomBytes(31).toString('base64');
    for (const [links, value, key] of [
      [{ secret_env: VARIABLE }, undefined, 'links.secret_env'],
      [{ secret_env: VARIABLE }, '', 'links.secret_env'],
      [{ secret_env: VARIABLE }, short, 'links.secret_env'],
      [{ secret_env: VARIABLE }, `%${SECRET.toString('base64')}`, 'links.secret_env'],
      [{}, SECRET.toString('base64'), 'links.secret_env'],
      [{ secret_env: VARIABLE, extra: true }, SECRET.toString('base64'), 'links'],
      [{ secret_env: VARIABLE, require_signature: 'yes' }, SECRET.toString('base64'), 'links.require_signature'],
    ] as const) {
      const { exitCode, stderr } = await installation.startWithLinks(links, { env: value === undefined ? {} : { [VARIABLE]: value } });
      expect([exitCode, stderr.includes(key)], `${String(value)}: ${stderr}`).toEqual([1, true]);
      if (value !== undefined && value !== '') expect(stderr).not.toContain(value);
    }
  });

  it('does not start with links and no sign-in mode', async () => {
    const installation = await install(mode);
    const answer = await installation.startWithLinks({ secret_env: VARIABLE }, { signIn: false, env: { [VARIABLE]: SECRET.toString('base64') } });
    expect(answer).toEqual({ exitCode: 1, stderr: `${LINKS_WITHOUT_MODE_MESSAGE}\n` });
  });
});
