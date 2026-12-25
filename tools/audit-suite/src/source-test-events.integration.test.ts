import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { COMMAND_RULES, ROUTE_RULES, type AuditRule } from '../../../services/api/src/audit/route-rules.js';
import { rows } from '../../../services/api/src/testing/database.js';
import { useInstallations, type Installation } from '../../../services/api/src/testing/installation.js';
import { serverAnswers, sourceTestCommand } from './source-server.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const folder = mkdtempSync(join(tmpdir(), 'audit-source-test-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The events of the reads of one test of a source whose schema fits its mapping. */
const ALWAYS = ['source.capabilities', 'source.degree_probe', 'source.privileges', 'source.schema_indexes', 'source.schema_tokens'];
/** A source is searched for duplicated IDs only where no constraint holds them unique. */
const WRITTEN = { constrained: ALWAYS, unconstrained: [...ALWAYS, 'source.stable_id_duplicates'] } as const;

const listed = (rule: AuditRule | undefined): readonly string[] => (rule !== undefined && 'events' in rule ? rule.events.map((event) => event.name).sort() : []);

/** The names of the events `action` adds, each once. */
async function written(app: Installation, action: () => Promise<void>): Promise<readonly string[]> {
  const before = (await rows(app.database.ownerUrl, 'SELECT id FROM audit_events')).map((row) => row['id']);
  await action();
  const added = await rows(app.database.ownerUrl, 'SELECT DISTINCT action FROM audit_events WHERE NOT (id = ANY ($1::uuid[]))', [before]);
  return added.map((row) => String(row['action'])).sort();
}

describe.each(['constrained', 'unconstrained'] as const)('the events of a test of a source whose IDs are %s', (ids) => {
  it('are, for the route, the ones of its reads, all listed by its row', async () => {
    const app = await install('user_based', { answers: serverAnswers(ids) });
    const session = await app.signIn(app.people.first);
    const found = await written(app, async () => {
      const answer = await app.call(session, { method: 'POST', url: '/v1/sources/demo/test' });
      expect(answer.statusCode, answer.body).toBe(200);
    });
    expect(found).toEqual(WRITTEN[ids]);
    expect(listed(ROUTE_RULES['POST /v1/sources/:id/test'])).toEqual(WRITTEN.unconstrained);
  });

  it('are, for test-source, the ones of its reads, all listed by its row', async () => {
    const app = await install('user_based');
    const { run } = sourceTestCommand(app, folder, ids);
    const found = await written(app, async () => expect(await run()).toBe(0));
    expect(found).toEqual(WRITTEN[ids]);
    expect(listed(COMMAND_RULES['test-source'])).toEqual(WRITTEN.unconstrained);
  });
});
