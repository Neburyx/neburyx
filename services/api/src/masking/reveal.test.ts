import { createRolePolicy } from '@neburyx/ee-policy';
import { entityReadResponseSchema, type ResolvedPrincipal } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { createEntityReader } from '../entities/entity-reader.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { createLogger } from '../logger.js';
import type { Principal } from '../seams/seams.js';
import { EMAIL, GRANT_HOLDER, PERSON_PATH, PHONE, removeRevealRig, REVEAL_MAPPING, revealRig, revealsIn } from '../testing/reveal-rig.js';
import { permittedToReveal } from './reveal-permit.js';
import { SENSITIVE_ACCESS_ACTION } from './reveal.js';

afterAll(removeRevealRig);

const maskedBy = (body: unknown) => entityReadResponseSchema.parse(body).properties.filter((property) => property.masked === true).map((property) => property.maskedBy);

describe('an entity read by a person who may reveal on the source', () => {
  it('holds the values when the request says mask=false, after the event of the reveal', async () => {
    const { get, events, readsBefore } = revealRig();
    const response = await get(`${PERSON_PATH}?mask=false`);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(EMAIL);
    expect(response.body).toContain(PHONE);
    expect(maskedBy(response.json())).toEqual([]);
    expect(revealsIn(events)).toEqual([
      { actorId: GRANT_HOLDER.id, actorRole: 'investigator', action: 'sensitive.access', result: 'success', sourceId: 'demo', traceId: expect.any(String), detail: { sensitiveAccess: { fields: ['person.email', 'person.phone'] } } },
    ]);
    expect(events[0]?.action).toBe('sensitive.access');
    expect(readsBefore[0]).toBe(0);
    expect(events.filter((event) => event.action !== 'sensitive.access')).not.toEqual([]);
  });

  it('is refused, with the source unread, when the event of the reveal cannot be stored', async () => {
    const { get, executor } = revealRig({ fails: (event) => event.action === 'sensitive.access' });
    const response = await get(`${PERSON_PATH}?mask=false`);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(response.body).not.toContain(EMAIL);
    expect(executor.calls).toEqual([]);
  });

  it.each(['', '?mask=true'])('is masked, without the lock and without a reveal on record, for %s', async (query) => {
    const { get, events } = revealRig();
    const response = await get(`${PERSON_PATH}${query}`);
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(EMAIL);
    expect(response.body).not.toContain(PHONE);
    expect(maskedBy(response.json())).toEqual(['request', 'request']);
    expect(response.headers['x-neburyx-mask-floor']).toBeUndefined();
    expect(response.headers['x-neburyx-mask-source']).toBeUndefined();
    expect(revealsIn(events)).toEqual([]);
  });

  it('refuses a mask of another kind, with no reveal on record', async () => {
    const { get, events } = revealRig();
    expect((await get(`${PERSON_PATH}?mask=no`)).statusCode).toBe(400);
    expect(revealsIn(events)).toEqual([]);
  });

  it('is answered as before while the reveal is switched off', async () => {
    const { get, events, queued } = revealRig({ policy: createRolePolicy() });
    const response = await get(`${PERSON_PATH}?mask=false`);
    expect(response.body).not.toContain(EMAIL);
    expect(maskedBy(response.json())).toEqual(['policy', 'policy']);
    expect(response.headers['x-neburyx-mask-floor']).toBe('policy');
    expect(response.headers['x-neburyx-mask-source']).toBe('demo');
    expect([...revealsIn(events), ...revealsIn(queued)]).toEqual([]);
  });
});

describe('the requests of one turn of the switch', () => {
  const TURN = '6f1c3a52-9d2e-4a58-9a57-0f4a1c2b3d4e';

  it('store one event, and a new turn, another source, a new version or another person stores its own', async () => {
    let person = GRANT_HOLDER;
    const { running, events } = revealRig({ principal: () => person });
    const { reveal, close } = await running();
    const counts: number[] = [];
    const after = async (marker: string | undefined, path?: string) => {
      expect((await reveal(marker, path)).body).toContain(EMAIL);
      counts.push(revealsIn(events).length);
    };
    await after(TURN);
    await after(TURN);
    await after('0b0e7c11-4f7a-4f0e-9d2c-7a1f2e3d4c5b');
    await after(TURN, PERSON_PATH.replace('/demo/', '/second/'));
    person = { ...GRANT_HOLDER, grantsVersion: 4 };
    await after(TURN);
    person = { ...GRANT_HOLDER, id: '00000000-0000-4000-8000-0000000000aa' };
    await after(TURN);
    await after(undefined);
    await after('not a marker');
    await after('not a marker');
    expect(counts).toEqual([1, 1, 2, 3, 4, 5, 6, 7, 8]);
    await close();
  });

  it('are all held back until the one event is stored', async () => {
    let release = (): void => undefined;
    const writing = new Promise<void>((resolve) => (release = resolve));
    const { running, events, executor } = revealRig({ held: (event) => (event.action === SENSITIVE_ACCESS_ACTION ? writing : Promise.resolve()) });
    const { reveal, close } = await running();
    let answered = 0;
    const both = [reveal(TURN), reveal(TURN)].map((each) => each.then((response) => ((answered += 1), response)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([answered, executor.calls.length]).toEqual([0, 0]);
    release();
    for (const response of await Promise.all(both)) expect(response.body).toContain(EMAIL);
    expect(revealsIn(events)).toHaveLength(1);
    await close();
  });

  it('are refused while the event cannot be stored, and the next one stores it', async () => {
    let failing = true;
    const { running, events, executor } = revealRig({ fails: (event) => failing && event.action === SENSITIVE_ACCESS_ACTION });
    const { reveal, close } = await running();
    for (const response of await Promise.all([reveal(TURN), reveal(TURN)])) expect(response.statusCode).toBe(503);
    expect(executor.calls).toEqual([]);
    failing = false;
    expect((await reveal(TURN)).body).toContain(EMAIL);
    expect(revealsIn(events)).toHaveLength(1);
    await close();
  });
});

describe('a person who may read a source and may not reveal there', () => {
  const without = (role: ResolvedPrincipal['role'], viewSensitive: boolean): Principal => ({ ...GRANT_HOLDER, role, grants: [{ sourceId: 'demo', viewSensitive }] });

  it.each([
    ['an Investigator without the grant', without('investigator', false)],
    ['a Viewer whose grant row says view_sensitive', without('viewer', true)],
  ])('is answered masked and locked, with one denied event, as %s', async (_case, principal) => {
    const { get, events, queued } = revealRig({ principal });
    const response = await get(`${PERSON_PATH}?mask=false`);
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(EMAIL);
    expect(maskedBy(response.json())).toEqual(['policy', 'policy']);
    expect(response.headers['x-neburyx-mask-floor']).toBe('policy');
    expect(response.headers['x-neburyx-mask-source']).toBe('demo');
    expect(revealsIn(queued)).toEqual([
      { actorId: principal.id, actorRole: principal.role, action: 'sensitive.access', result: 'denied', sourceId: 'demo', traceId: expect.any(String), detail: { sensitiveAccess: { fields: ['person.email', 'person.phone'] } } },
    ]);
    expect(revealsIn(events)).toEqual([]);
  });

  it.each(['', '?mask=true'])('is noted nowhere for a request that asks for no values: %s', async (query) => {
    const { get, queued } = revealRig({ principal: without('investigator', false) });
    expect((await get(`${PERSON_PATH}${query}`)).headers['x-neburyx-mask-floor']).toBe('policy');
    expect(revealsIn(queued)).toEqual([]);
  });

  it('is answered the same when the denied event cannot be stored', async () => {
    const { get, queued } = revealRig({ principal: without('investigator', false), fails: (event) => event.action === SENSITIVE_ACCESS_ACTION });
    const response = await get(`${PERSON_PATH}?mask=false`);
    expect([response.statusCode, maskedBy(response.json())]).toEqual([200, ['policy', 'policy']]);
    expect(queued).toEqual([]);
  });

  it('records the refused request of a person without the grant while the reveal is switched off too', async () => {
    const { get, events, queued } = revealRig({ policy: createRolePolicy(), principal: without('investigator', false) });
    const response = await get(`${PERSON_PATH}?mask=false`);
    expect([response.statusCode, maskedBy(response.json())]).toEqual([200, ['policy', 'policy']]);
    expect([revealsIn(events), revealsIn(queued).map((event) => event.result)]).toEqual([[], ['denied']]);
  });

  it('is refused as today, with nothing on record of a reveal, without a grant on the source, an Administrator too', async () => {
    const { get, events, queued } = revealRig({ principal: { ...GRANT_HOLDER, role: 'administrator', grants: [{ sourceId: 'second', viewSensitive: false }] } });
    const response = await get(`${PERSON_PATH}?mask=false`);
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.body).not.toContain(EMAIL);
    expect([...revealsIn(events), ...revealsIn(queued)]).toEqual([]);
  });

  it('gets values on the source of their grant only, whether asked one after the other or at once, and the turn of one permits nothing on the other', async () => {
    const TURN = '6f1c3a52-9d2e-4a58-9a57-0f4a1c2b3d4e';
    const { running, events, queued } = revealRig({ principal: { ...GRANT_HOLDER, grants: [{ sourceId: 'demo', viewSensitive: true }, { sourceId: 'second', viewSensitive: false }] } });
    const { reveal, close } = await running();
    const other = PERSON_PATH.replace('/demo/', '/second/');
    const answers = [await reveal(TURN), await reveal(TURN, other), ...(await Promise.all([reveal(TURN, other), reveal(TURN), reveal(TURN, other)]))];
    expect(answers.map((response) => response.body.includes(EMAIL))).toEqual([true, false, false, true, false]);
    expect(revealsIn(events).map((event) => event.sourceId)).toEqual(['demo']);
    expect(revealsIn(queued).map((event) => event.sourceId)).toEqual(['second', 'second', 'second']);
    await close();
  });
});

describe('a gate read that says mask: false', () => {
  const version = 'investigator.g3.s1.m1';
  const read = async (principal: Principal) => {
    const { seams, gate } = revealRig({ principal });
    const reader = createEntityReader({ gate, mapping: REVEAL_MAPPING, access: createSourceAccess({ durableAudit: seams.audit, mapping: REVEAL_MAPPING, seams, declaredTypesOf: undefined, logger: createLogger({ write: () => undefined }) }) });
    return JSON.stringify(await reader.read({ traceId: 'tr-reveal', principal, sourceId: 'demo', entityType: 'person', stableId: 'p-1', mask: false }));
  };

  it('holds the values with the permission of this person for this source and version', async () => {
    expect(await read(permittedToReveal(GRANT_HOLDER, 'demo', version))).toContain(EMAIL);
  });

  it.each([
    ['no permission', GRANT_HOLDER],
    ['a permission for another source', permittedToReveal(GRANT_HOLDER, 'second', version)],
    ['a permission of another policy version', permittedToReveal(GRANT_HOLDER, 'demo', 'investigator.g2.s1.m1')],
    ['a copy of the person who was permitted', { ...permittedToReveal(GRANT_HOLDER, 'demo', version) }],
  ])('is masked with %s', async (_case, principal) => {
    expect(await read(principal)).not.toContain(EMAIL);
  });
});
