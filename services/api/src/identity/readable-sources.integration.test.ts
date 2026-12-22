import { meResponseSchema, sourcesResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { useInstallations } from '../testing/installation.js';
import { baseSource } from '../testing/mapping.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

async function setUp() {
  const installation = await install('user_based', { moreSources: [baseSource({ id: 'second' })] });
  const person = await installation.signIn(installation.people.first);
  const grant = (sourceId: string) => installation.sql('INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, $2, $1) ON CONFLICT DO NOTHING', [person.userId, sourceId]);
  const revoke = (sourceId: string) => installation.sql('DELETE FROM source_grants WHERE user_id = $1 AND source_id = $2', [person.userId, sourceId]);
  const role = (name: string) => installation.sql('UPDATE users SET role = $2 WHERE id = $1', [person.userId, name]);
  const read = async (url: string): Promise<unknown> => {
    const answer = await installation.call(person, { method: 'GET', url });
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json();
  };
  /** The sources the person is shown: what the list names, which the person's own facts must name too. */
  const shown = async (): Promise<readonly string[]> => {
    const listed = sourcesResponseSchema.parse(await read('/v1/sources')).items.map((item) => item.id);
    expect(meResponseSchema.parse(await read('/v1/me')).sources.map((item) => item.sourceId)).toEqual(listed);
    return listed;
  };
  return { installation, grant, revoke, role, shown };
}

describe('the sources a signed-in person is shown', () => {
  it.each(['administrator', 'investigator', 'viewer'])('are those a %s holds a grant for: none, one, the other or both, as one session finds after each grant and revoke', async (name) => {
    const { role, grant, revoke, shown } = await setUp();
    await role(name);
    await revoke('demo');
    await revoke('second');
    expect(await shown()).toEqual([]);
    await grant('demo');
    expect(await shown()).toEqual(['demo']);
    await grant('second');
    expect(await shown()).toEqual(['demo', 'second']);
    await revoke('demo');
    expect(await shown()).toEqual(['second']);
    await revoke('second');
    expect(await shown()).toEqual([]);
  });

  it('leave out a source that is still stored and granted but no longer in the mapping', async () => {
    const { installation, grant, shown } = await setUp();
    await installation.sql("INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) SELECT 'gone', 'gone', connector, uri, database, secret_ref, config_hash, identity_hash FROM sources WHERE id = 'demo'");
    await grant('gone');
    expect(await shown()).toEqual(['demo', 'second']);
  });
});
