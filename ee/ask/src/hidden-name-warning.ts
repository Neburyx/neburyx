import type { AskFolder, ConfigureContext, ConfigureWarning } from '@neburyx/contracts';
import { withoutPassagesNaming } from './case-summary/withheld-names.js';

/** A text of the operator's that the model is sent as written: what a warning calls it, the source it is sent for (absent: every source) and its parts, each searched on its own. */
export interface SentText {
  readonly from: string;
  readonly sourceId?: string;
  readonly parts: readonly string[];
}

/** The texts of the Ask folder that reach the model: each source's classification text and, where the assistant offers them as tools, the names and labels of its template intents. */
export function folderTexts(folder: AskFolder | undefined, offersIntents: boolean): readonly SentText[] {
  return (folder?.sourceIds ?? []).flatMap((sourceId) => {
    const source = folder?.source(sourceId);
    if (source === undefined) return [];
    const classification = { from: 'classification.md', sourceId, parts: [source.classification.text] };
    if (!offersIntents) return [classification];
    const intents = source.intents.flatMap((intent) => (intent.kind === 'template' ? [intent.name, ...(intent.label === undefined ? [] : [intent.label])] : []));
    return [classification, { from: 'a name or label of a template intent in intents.json', sourceId, parts: intents }];
  });
}

/**
 * One warning for each text and source where the text names something hidden from a role on that source. It holds the source, the setting or file, the roles and the names, which are the mapping's, and nothing else of the text.
 */
export function hiddenNameWarnings(withheld: ConfigureContext['withheldNames'], texts: readonly SentText[]): ConfigureWarning[] {
  return Object.entries(withheld ?? {}).flatMap(([sourceId, byRole]) =>
    texts.flatMap((text) => {
      if (text.sourceId !== undefined && text.sourceId !== sourceId) return [];
      const found = Object.entries(byRole).flatMap(([role, names]) => {
        // the very match that leaves a passage out of the typology, so that what is left out there is warned about here
        const held = names.filter((name) => text.parts.some((part) => withoutPassagesNaming(part, [name]) !== part));
        return held.length === 0 ? [] : [`${role}: ${held.map((name) => `"${name}"`).join(', ')}`];
      });
      if (found.length === 0) return [];
      return [{ event: 'ai.hidden_name_sent', message: `source "${sourceId}": ${text.from} names what is hidden from a role (${found.join('; ')}) and is sent to the model as written, also for a person of that role; take the name out` }];
    }),
  );
}
