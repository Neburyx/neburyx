import { describe, expect, it } from 'vitest';
import { OTHER, PERSON, finishedRun, key } from './checked-list-test-support.js';
import { SEEDED_PROPERTIES, saveRig, showRig } from './save-route-test-support.js';

const SENTINELS = Object.values(SEEDED_PROPERTIES).map(String);

/** Everything a path leaves behind that a person or a log could read. */
const trailOf = (...parts: unknown[]): string => JSON.stringify(parts, (_name, value: unknown) => (value instanceof Error ? { ...value, message: value.message } : value));

describe('a saved checked list holds no value', () => {
  it('SentinelsNeverAppear: no seeded value reaches the stored row, the events, the answers or the errors of a save, a refusal, a display or a stale display', async () => {
    const saved = saveRig();
    const answer = await saved.save();
    const document = saved.rows.get(PERSON)?.document;
    if (document === undefined) throw new Error('the fixture run was not saved');
    const again = await saved.thrown();
    const refusals = [saveRig({ row: finishedRun({ userId: OTHER }) }), saveRig({ hidden: new Set([key('step-2')]) }), saveRig({ investigation: { status: 'closed', sourceIdentity: 'identity-1' } }), saveRig({ durable: 'fails' })];
    const refused = await Promise.all(refusals.map(async (rig) => [await rig.thrown(), rig.queued, rig.writer.events]));
    const shown = await showRig({ stored: { document, saverName: 'One' } }).show();
    const withheld = await showRig({ stored: { document, saverName: 'One' }, hidden: new Set([key('step-1')]) }).show();
    const stale = await showRig({ stored: { document, saverName: 'One' }, policyVersion: 'p2' }).show();
    const failed = await showRig({ stored: { document, saverName: 'One' }, failure: new Error('socket closed') }).thrown();
    const trail = trailOf(answer, document, saved.writer.events, saved.queued, again, refused, shown, withheld, stale, failed);
    expect(trail.length).toBeGreaterThan(1000);
    for (const sentinel of SENTINELS) expect(trail, sentinel).not.toContain(sentinel);
    // the canary: the gate's fixture did hand the values out to the save, so their absence is the route's doing
    expect(saved.reads.keys).toBeGreaterThan(0);
    expect(trailOf(SEEDED_PROPERTIES)).toContain(SENTINELS[0]);
  });
});
