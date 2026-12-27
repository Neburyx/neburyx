import type { AskFolder, AskIntent, ExtensionRequest, ExtensionRoute, HiddenTypes } from '@neburyx/contracts';
import { namesHidden } from '../case-summary/withheld-names.js';

/** The settings of a template intent that name a type or a derived rule, and which of those each names; a value that starts with `$` is filled by the request's value of that parameter. */
const NAMING_SETTINGS: ReadonlyMap<string, keyof HiddenTypes['shown']> = new Map([
  ['entityType', 'entityTypes'],
  ['entityTypes', 'entityTypes'],
  ['attributeType', 'entityTypes'],
  ['targetType', 'entityTypes'],
  ['neighborTypes', 'entityTypes'],
  ['via', 'relationshipTypes'],
  ['relTypes', 'relationshipTypes'],
  ['ruleId', 'derivedRules'],
]);

type Named = readonly [keyof HiddenTypes['shown'], string];

function namedBy(setting: unknown, key: string): readonly Named[] {
  if (typeof setting === 'string') {
    const kind = NAMING_SETTINGS.get(key);
    return kind === undefined ? [] : [[kind, setting]];
  }
  if (Array.isArray(setting)) return setting.flatMap((entry) => namedBy(entry, key));
  if (typeof setting !== 'object' || setting === null) return [];
  return Object.entries(setting).flatMap(([name, value]) => namedBy(value, name));
}

/** The parameters of an intent that take the name of a type or of a derived rule, each with which of the three it names. */
export const typeParametersOf = (intent: AskIntent): ReadonlyMap<string, keyof HiddenTypes['shown']> =>
  new Map(intent.kind === 'template' ? namedBy(intent.settings, '').flatMap(([kind, name]) => (name.startsWith('$') ? [[name.slice(1), kind] as const] : [])) : []);

/** A query of the folder's own is refused by the gate for a person with a hidden type, and a template intent is when it names what their view does not hold. */
export function bindable(intent: AskIntent, hidden: HiddenTypes): boolean {
  if (intent.kind !== 'template') return false;
  return namedBy(intent.settings, '').every(([kind, name]) => name.startsWith('$') || hidden.shown[kind].includes(name));
}

/** Whether an intent is offered to the person: the gate would run it, and none of the texts it is offered with names what is hidden from them. */
export function permitted(intent: AskIntent, hidden: HiddenTypes): boolean {
  return bindable(intent, hidden) && ![intent.name, intent.label ?? '', ...intent.parameters].some((text) => namesHidden(text, hidden.names));
}

/**
 * The values of a request as a progress line may tell them before the gate has judged them: none when one of them names, where the intent takes a type or a derived rule, what the person's view does not hold.
 * A hidden name and one nothing declares are told alike.
 */
export function tellableValues<T extends Readonly<Record<string, string>>>(intent: AskIntent | undefined, values: T, hidden: HiddenTypes | undefined): T | undefined {
  if (hidden === undefined || intent?.kind !== 'template') return values;
  const shown = namedBy(intent.settings, '').every(([kind, name]) => {
    const value = name.startsWith('$') ? values[name.slice(1)] : undefined;
    return value === undefined || hidden.shown[kind].includes(value);
  });
  return shown ? values : undefined;
}

function permittedFolder(folder: AskFolder | undefined, request: Pick<ExtensionRequest, 'hiddenTypes'>): AskFolder | undefined {
  const { hiddenTypes } = request;
  if (folder === undefined || hiddenTypes === undefined) return folder;
  return {
    sourceIds: folder.sourceIds,
    source: (sourceId) => {
      const source = folder.source(sourceId);
      const hidden = hiddenTypes(sourceId);
      return source === undefined || hidden === undefined ? source : { ...source, intents: source.intents.filter((intent) => permitted(intent, hidden)) };
    },
    intent: (sourceId, name) => {
      const found = folder.intent(sourceId, name);
      const hidden = hiddenTypes(sourceId);
      return found === undefined || hidden === undefined || permitted(found, hidden) ? found : undefined;
    },
  };
}

/** A route that reads the folder, with the folder of each request cut to what its caller may use: the route is made again for the request, over that folder. */
export function overPermittedFolder(folder: () => AskFolder | undefined, route: (folder: () => AskFolder | undefined) => ExtensionRoute): ExtensionRoute {
  return { ...route(folder), handler: (request) => route(() => permittedFolder(folder(), request)).handler(request) };
}
