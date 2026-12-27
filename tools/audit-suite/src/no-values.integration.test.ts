import { describe, expect, it } from 'vitest';
import { createStdoutSink } from '../../../services/api/src/audit/stdout-sink.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { rows } from '../../../services/api/src/testing/database.js';
import { wrongCodeOf } from '../../../services/api/src/testing/sign-in-rig.js';
import { CLIENT_ADDRESS, expectNothingMarked, loggedCount, loggedSince, storedMarked } from './marked-events.js';
import { useMarkedInstallations } from './marked-installations.js';
import { settled } from './route-calls.js';

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const EVENT = 'INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id';
const BY_NOBODY = `VALUES (gen_random_uuid(), gen_random_uuid(), 'viewer'`;

// every other search of the suite reports nothing, so these show that it can report
describe('a marked value planted in the trail', () => {
  it('is reported in a stored event, and in a column either table gets later', async () => {
    const app = await install('user_based');
    const { userId } = await app.signIn(app.people.first);
    await settled(app);
    await expectNothingMarked(app.database);

    const owner = app.database.ownerUrl;
    await rows(owner, `${EVENT}, resource_ref) ${BY_NOBODY}, 'entity.load', 'success', 'planted', $1)`, [marked('reference')]);
    expect(await storedMarked(app.database)).toEqual(['audit_events entity.load: resource_ref']);
    await expect(expectNothingMarked(app.database)).rejects.toThrow('marked values stored');

    await rows(owner, 'ALTER TABLE audit_events ADD COLUMN added_later text');
    await rows(owner, 'ALTER TABLE pattern_events ADD COLUMN added_later text');
    await rows(owner, `${EVENT}, added_later) ${BY_NOBODY}, 'graph.expand', 'success', 'planted', $1)`, [marked('audit column')]);
    await rows(owner, `INSERT INTO pattern_events (id, source_id, pattern_id, actor_id, action, pattern_version, added_later) VALUES (gen_random_uuid(), 'demo', gen_random_uuid(), $1, 'saved', 1, $2)`, [userId, marked('pattern column')]);
    expect([...(await storedMarked(app.database))].sort()).toEqual(['audit_events entity.load: resource_ref', 'audit_events graph.expand: added_later', 'pattern_events saved: added_later']);
  });

  it('is reported in a line of the log sink', async () => {
    const app = await install('user_based');
    await expectNothingMarked(app.database);
    await createStdoutSink().record({ actorId: '00000000-0000-4000-8000-000000000001', actorRole: null, action: 'entity.load', result: 'success', traceId: 'planted', resourceRef: marked('line') });
    await expect(expectNothingMarked(app.database)).rejects.toThrow('marked values logged');
  });
});

describe('the client address of a sign-in of the break-glass account', () => {
  it('is held for a sign-in that succeeds and one that is refused, and reported in the event of any other action', async () => {
    const app = await install('sso', { breakGlass: true });
    const account = await app.makeBreakGlass(marked('glass.example'));
    const person = await app.browser();
    const challenge = await person.login(account.login, account.password);
    const before = loggedCount();
    expect((await person.mfa(challenge, wrongCodeOf(account.key))).statusCode).toBe(400);
    // the account takes one password step from an address in ten seconds, and a challenge is good for one code
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    await account.signIn();
    await settled(app);

    const held = await rows(app.database.ownerUrl, `SELECT result, detail->>'clientAddress' AS address FROM audit_events WHERE action = 'auth.break_glass.signin' ORDER BY result`);
    expect(held).toEqual([
      { result: 'refused', address: CLIENT_ADDRESS },
      { result: 'success', address: CLIENT_ADDRESS },
    ]);
    // the refused sign-in has a line in the log sink, which the search allows as it allows the stored event
    expect(loggedSince(before)).toContain('auth.break_glass.signin');
    await expectNothingMarked(app.database);

    await rows(app.database.ownerUrl, `${EVENT}, detail) ${BY_NOBODY}, 'auth.signin', 'success', 'planted', jsonb_build_object('clientAddress', $1::text))`, [CLIENT_ADDRESS]);
    expect(await storedMarked(app.database)).toEqual(['audit_events auth.signin: detail.clientAddress']);
  });
});
