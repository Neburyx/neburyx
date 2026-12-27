import type { AskFolder, ConfigureContext, ConfigureWarning, HiddenTypes, TypeDescriptions } from '@neburyx/contracts';
import { bindable } from './assistant/permitted-folder.js';
import { namesHidden } from './case-summary/withheld-names.js';

/**
 * A text of the operator's that reaches the model: what a warning calls it, the source it is sent for (absent: every source), the parts sent for a person with these types hidden, each searched on its own, and what
 * is done instead for a person from whom a part names something hidden.
 */
export interface SentText {
  readonly from: string;
  readonly sourceId?: string;
  readonly instead: string;
  readonly partsFor: (hidden: HiddenTypes) => readonly string[];
}

export const NOT_SENT = 'it is not sent for a person of that role';

/** The texts of the Ask folder that reach the model: each source's classification text, the names and labels of the intents offered as tools where the assistant offers them, and the typology where it is the one sent. */
export function folderTexts(folder: AskFolder | undefined, sends: { readonly intents: boolean; readonly typology: boolean }): readonly SentText[] {
  return (folder?.sourceIds ?? []).flatMap((sourceId) => {
    const source = folder?.source(sourceId);
    if (source === undefined) return [];
    const { typology } = source;
    const offered = (hidden: HiddenTypes): readonly string[] => source.intents.filter((intent) => bindable(intent, hidden)).flatMap((intent) => [intent.name, intent.label ?? '', ...intent.parameters]);
    return [
      { from: 'classification.md', sourceId, instead: `${NOT_SENT}: the model is given the list of the questions they may ask in its place`, partsFor: () => [source.classification.text] },
      ...(sends.intents ? [{ from: 'a name or label of a template intent in intents.json', sourceId, instead: 'the question is not offered to a person of that role', partsFor: offered }] : []),
      ...(sends.typology && typology !== undefined ? [{ from: 'typologies.md', sourceId, instead: NOT_SENT, partsFor: () => [typology.text] }] : []),
    ];
  });
}

/** The descriptions and display names of the mapping file that reach the model: those of the types a role is shown. */
export function descriptionTexts(all: Readonly<Record<string, TypeDescriptions>> | undefined): readonly SentText[] {
  return Object.entries(all ?? {}).map(([sourceId, { entityTypes, relationshipTypes }]) => ({
    from: 'a description or display name of a type in the mapping file',
    sourceId,
    instead: NOT_SENT,
    partsFor: (hidden) => [
      ...entityTypes.filter((entity) => hidden.shown.entityTypes.includes(entity.type)).flatMap((entity) => [entity.description ?? '', entity.displayName]),
      ...relationshipTypes.filter((relationship) => hidden.shown.relationshipTypes.includes(relationship.type)).map((relationship) => relationship.description ?? ''),
    ],
  }));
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
        // the very match that leaves a text out, so that what is left out is warned about here
        const held = hidden.names.filter((name) => parts.some((part) => namesHidden(part, [name])));
        return held.length === 0 ? [] : [`${role}: ${held.map((name) => `"${name}"`).join(', ')}`];
      });
      if (found.length === 0) return [];
      return [{ event: 'ai.hidden_name_left_out', message: `source "${sourceId}": ${text.from} names what is hidden from a role (${found.join('; ')}), so ${text.instead}; take the name out` }];
    }),
  );
}
