import { createEnterpriseExtension } from '@neburyx/ee-ask';
import type { AskClassifier, AuditEvent } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { communitySeams } from '../seams/community-seams.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { startSearchApp, widget } from '../testing/search-app.js';

afterAll(removeAskFolders);

const INTENTS = { widgetById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'widget', stableId: '$id' } } } };

/** An application with the enterprise extension whose durable store refuses every event of a read while `down()` is true. */
async function started(down: () => boolean) {
  const extension = createEnterpriseExtension();
  const configured = await extension.configure?.({ preview: true }, { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS) }, { sourceIds: ['demo'] });
  expect(configured?.ok).toBe(true);
  const stored: AuditEvent[] = [];
  const readAudit = { record: (event: AuditEvent) => (down() ? Promise.reject(new Error('the store is down')) : (stored.push(event), Promise.resolve())) };
  extension.attachDurableAudit?.(readAudit);
  const classifier: AskClassifier = { availability: () => ({ available: true }), classify: async () => ({ ok: true, intent: 'widgetById', entities: { id: 'W-001' } }) };
  const rig = await startSearchApp({ rows: [widget(1)], readAudit, appOptions: { extension, previewOn: true, seams: { ...communitySeams(), readAudit, askClassifier: classifier } } });
  return { ...rig, stored };
}

const ask = (app: Awaited<ReturnType<typeof started>>['app']) => app.inject({ method: 'POST', url: '/v1/ask', payload: JSON.stringify({ sourceId: 'demo', question: 'Show widget W-001' }), headers: { 'content-type': 'application/json' } });

describe('the fresh reads of the mounted capabilities in the running application', () => {
  it('answers an Ask question with the read through the runner when its event is stored, and with nothing of the read when the store refuses it', async () => {
    let down = false;
    const { app, stored } = await started(() => down);
    const answered = await ask(app);
    expect(answered.statusCode).toBe(200);
    expect(answered.body).toContain('W-001');
    expect(stored.some((event) => event.action === 'entity.load')).toBe(true);
    down = true;
    const refused = await ask(app);
    expect(refused.statusCode).toBe(503);
    expect(refused.json().error.code).toBe('AUDIT_UNAVAILABLE');
    expect(refused.body).not.toContain('W-001');
    expect(refused.body).not.toContain('"nodes"');
    await app.close();
  });
});
