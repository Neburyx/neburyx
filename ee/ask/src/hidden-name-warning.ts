import type { AskFolder, ConfigureContext, ConfigureWarning, HiddenTypes } from '@neburyx/contracts';
import { permitted } from './assistant/permitted-folder.js';
import { withoutPassagesNaming } from './case-summary/withheld-names.js';

/** A text of the operator's that the model is sent as written: what a warning calls it, the source it is sent for (absent: every source) and the parts sent for a person with these types hidden, each searched on its own. */
export interface SentText {
  readonly from: string;
  readonly sourceId?: string;
  readonly partsFor: (hidden: HiddenTypes) => readonly string[];
}

/** The texts of the Ask folder that reach the model: each source's classification text and, where the assistant offers them as tools, the names and labels of the intents it offers the person. */
export function folderTexts(folder: AskFolder | undefined, offersIntents: boolean): readonly SentText[] {
  return (folder?.sourceIds ?? []).flatMap((sourceId) => {
    const source = folder?.source(sourceId);
    if (source === undefined) return [];
    const classification = { from: 'classification.md', sourceId, partsFor: () => [source.classification.text] };
    if (!offersIntents) return [classification];
    const partsFor = (hidden: HiddenTypes): readonly string[] => source.intents.filter((intent) => permitted(intent, hidden)).flatMap((intent) => [intent.name, ...(intent.label === undefined ? [] : [intent.label])]);
    return [classification, { from: 'a name or label of a template intent in intents.json', sourceId, partsFor }];
  });
}

/**
 * One warning for each text and source where the text names something hidden from a role on that source. It holds the source, the setting or file, the roles and the names, which are the mapping's, and nothing else of the text.
 */
export function hiddenNameWarnings(hiddenTypesByRole: ConfigureContext['hiddenTypesByRole'], texts: readonly SentText[]): ConfigureWarning[] {
  return Object.entries(hiddenTypesByRole ?? {}).flatMap(([sourceId, byRole]) =>
    texts.flatMap((text) => {
      if (text.sourceId !== undefined && text.sourceId !== sourceId) return [];
      const found = Object.entries(byRole).flatMap(([role, hidden]) => {
        const parts = text.partsFor(hidden);
        // the very match that leaves a passage out of the typology, so that what is left out there is warned about here
        const held = hidden.names.filter((name) => parts.some((part) => withoutPassagesNaming(part, [name]) !== part));
        return held.length === 0 ? [] : [`${role}: ${held.map((name) => `"${name}"`).join(', ')}`];
      });
      if (found.length === 0) return [];
      return [{ event: 'ai.hidden_name_sent', message: `source "${sourceId}": ${text.from} names what is hidden from a role (${found.join('; ')}) and is sent to the model as written, also for a person of that role; take the name out` }];
    }),
  );
}
