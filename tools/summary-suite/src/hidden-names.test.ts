import { describe, expect, it } from 'vitest';
import { parseMapping } from '../../../services/api/src/mapping/load.js';
import { routeCatalogsFor } from '../../../services/api/src/registry/route-catalogs.js';
import { LOCAL_IDENTITY } from '../../../services/api/src/testing/app-store.js';
import { fileRules, ruledFileOf, signedIn, type RuledRole } from '../../../services/api/src/testing/file-rules.js';
import { baseSource } from '../../../services/api/src/testing/mapping.js';
import { replyOf, startRig } from './testing/rig.js';
import { node, reading } from './view.js';

const view = reading([node('widget', 'W-1', 'Widget W-1')]);

/** A draft that writes the name, and what a person with the hidden names is answered and sends the model, the name written as one word. */
async function draftedWith(name: string, hiddenNames: readonly string[] | undefined) {
  const rig = startRig({ replies: [replyOf({ text: 'Widget W-1 is shown.', cites: ['n1'] }, { text: `Widget W-1 is near a ${name}.`, cites: ['n1'] })], ...(hiddenNames === undefined ? {} : { hiddenNames }) });
  const answer = await rig.summarize(view);
  const { summaryToken: _token, ...shown } = answer as typeof answer & { readonly summaryToken?: string };
  return { shown: JSON.stringify(shown).replaceAll(name, '<name>'), requests: JSON.stringify(rig.requests).replaceAll(name, '<name>') };
}

describe('the case summary of a person with a hidden type', () => {
  it('is, for a draft that names it, the summary of a draft that names nothing declared, and no request sends the model the hidden names', async () => {
    const hidden = await draftedWith('gizmo', ['gizmo', 'Contraption']);
    expect(hidden.shown).toContain('Widget W-1 is near a <name>.');
    expect(hidden).toEqual(await draftedWith('doodad', ['gizmo', 'Contraption']));
    expect(hidden.requests).not.toMatch(/gizmo|contraption/iu);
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
  it.each(['sprocket', 'cogwheel', 'flywheel', 'meshes with'])('treats a draft that writes "%s", a name of what the rule hides, as one that writes a name nothing declares', async (name) => {
    const names = await namesFor('investigator');
    expect(names?.length).toBeGreaterThan(0);
    const hidden = await draftedWith(name, names);
    expect(hidden.shown).toContain('Widget W-1 is near a <name>.');
    expect(hidden).toEqual(await draftedWith('doodad', names));
    expect(hidden.requests).not.toMatch(/sprocket|cogwheel|flywheel|meshes/iu);
  });
});
