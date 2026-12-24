import { degreePreviewSchema, derivedNeighborsResponseSchema, meResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { useInstallations, type Sent } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const RULE = { id: 'same-gizmo', from: 'widget', to: 'widget', via: ['LINKS', 'gizmo', 'LINKS'], rule_version: 1 };
const READS = [{ url: '/v1/graph/preview-expansion' }, { url: '/v1/graph/derived-neighbors' }] as const;
const asked = (url: string, sourceId: string): Sent => ({ method: 'POST', url, payload: { sourceId, ref: { entityType: 'widget', stableId: 'W-1' } } });

async function viewer() {
  const installation = await install('user_based', { declares: { derived: [RULE] } });
  const person = await installation.signIn(installation.people.first);
  await installation.sql("UPDATE users SET role = 'viewer' WHERE id = $1", [person.userId]);
  await installation.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'demo', $1) ON CONFLICT DO NOTHING", [person.userId]);
  const me = meResponseSchema.parse((await installation.call(person, { method: 'GET', url: '/v1/me' })).json());
  expect([me.principal.role, me.capabilities]).toEqual(['viewer', ['explore']]);
  const revoke = () => installation.sql("DELETE FROM source_grants WHERE user_id = $1 AND source_id = 'demo'", [person.userId]);
  return { installation, person, revoke };
}

describe('the graph reads of the inspector for a signed-in Viewer', () => {
  it('answer for a source the Viewer holds a grant for', async () => {
    const { installation, person } = await viewer();
    const preview = await installation.call(person, asked('/v1/graph/preview-expansion', 'demo'));
    expect(preview.statusCode, preview.body).toBe(200);
    expect(degreePreviewSchema.parse(preview.json()).byNeighborType.map((entry) => entry.entityType)).toEqual(['gizmo']);
    const derived = await installation.call(person, asked('/v1/graph/derived-neighbors', 'demo'));
    expect(derived.statusCode, derived.body).toBe(200);
    expect(derivedNeighborsResponseSchema.parse(derived.json()).results.map((result) => [result.ruleId, result.count.quality])).toEqual([['same-gizmo', 'exact']]);
    expect(installation.executor.calls.map((call) => call.templateId)).toContain('derived-rule-run');
  });

  it.each(READS)('refuses $url once the grant is gone, as for a source that is not configured, and reads nothing', async ({ url }) => {
    const { installation, person, revoke } = await viewer();
    await revoke();
    const read = installation.executor.calls.length;
    const answered = async (sourceId: string) => {
      const answer = await installation.call(person, asked(url, sourceId));
      return [answer.statusCode, answer.body.replace(/"traceId":"[^"]*"/g, '"traceId":"-"')];
    };
    const refused = await answered('demo');
    expect(refused).toEqual(await answered('nowhere'));
    expect(refused[0]).toBe(404);
    expect(installation.executor.calls.length).toBe(read);
  });
});
