import { describe, expect, it } from 'vitest';
import { parseMapping } from '../../../services/api/src/mapping/load.js';
import { routeCatalogsFor } from '../../../services/api/src/registry/route-catalogs.js';
import { LOCAL_IDENTITY } from '../../../services/api/src/testing/app-store.js';
import { fileRules, ruledFileOf, signedIn, type RuledRole } from '../../../services/api/src/testing/file-rules.js';
import { baseSource } from '../../../services/api/src/testing/mapping.js';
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

const mapping = parseMapping(
  ruledFileOf(
    baseSource({
      id: 'demo',
      entities: [
        { type: 'widget', label: 'Widget', stable_id: 'widgetId' },
        { type: 'sprocket', label: 'Cogwheel', stable_id: 'sprocketRef', display: { name: 'Flywheel' } },
      ],
      relationships: [{ type: 'MESHES_WITH', from: 'widget', to: 'sprocket' }],
      hidden_types: { investigator: { entities: ['sprocket'], relationships: ['MESHES_WITH'] } },
    }),
  ),
  'neburyx.yaml',
);

/** The names the application hands the summarizer for a person of the role: from the mapping file's rule, under the shipped role policy. */
async function namesFor(role: RuledRole): Promise<readonly string[] | undefined> {
  const { policy, declaredTypesOf } = fileRules(mapping);
  return (await routeCatalogsFor(policy, mapping, { ...LOCAL_IDENTITY.principal, ...signedIn(role) }, declaredTypesOf)).hiddenTypes('demo')?.names;
}

describe('the case summary under a type rule of the mapping file', () => {
  const naming = ['sprocket', 'cogwheel', 'flywheel', 'meshes with'];
  const drafted = replyOf({ text: 'Widget W-1 is shown.', cites: ['n1'] }, ...naming.map((name) => ({ text: `Widget W-1 is near a ${name}.`, cites: ['n1'] })));

  it('keeps no sentence that names the hidden type, its label, its display name or the hidden relationship type, each of which a role with no rule is shown', async () => {
    const open = await startRig({ replies: [drafted], hiddenNames: await namesFor('administrator') }).summarize(view);
    for (const name of naming) expect(JSON.stringify(open)).toContain(name);

    const rig = startRig({ replies: [drafted], hiddenNames: await namesFor('investigator') });
    const cut = await rig.summarize(view);
    expect(cut).toMatchObject({ status: 'partial', sentences: [{ text: 'Widget W-1 is shown.' }], removedCount: naming.length });
    expect(JSON.stringify(rig.requests[0])).not.toMatch(/sprocket|cogwheel|flywheel|meshes/iu);
  });
});
