import { describe, expect, it } from 'vitest';
import { replyOf, startRig } from './testing/rig.js';
import { node, reading } from './view.js';

const view = reading([node('widget', 'W-1', 'Widget W-1')]);
const reply = replyOf({ text: 'Widget W-1 is shown.', cites: ['n1'] }, { text: 'Widget W-1 is also a gizmo.', cites: ['n1'] });

describe('the case summary of a person with a hidden type', () => {
  it('keeps no sentence that names it, and sends its name in no request to the model', async () => {
    const whole = await startRig({ replies: [reply] }).summarize(view);
    expect(JSON.stringify(whole)).toContain('gizmo');
    const rig = startRig({ replies: [reply], hiddenNames: ['gizmo', 'Contraption'] });
    const cut = await rig.summarize(view);
    expect(cut).toMatchObject({ status: 'partial', sentences: [{ text: 'Widget W-1 is shown.' }], removedCount: 1 });
    expect(JSON.stringify(rig.requests)).not.toMatch(/gizmo|contraption/iu);
  });
});
