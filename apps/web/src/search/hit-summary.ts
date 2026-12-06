import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import { cutText } from '../cut/cut-label.js';

type EntityTypeProfile = SourceProfile['entityTypes'][number];

function valueText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/** The values of the key properties and the state property the source profile names for the entity type, in that order, as the page shows them; a value the server masked is shown as it came. */
export function summaryOf(node: GraphNode, type: EntityTypeProfile | undefined): readonly string[] {
  if (type === undefined) return [];
  const keys = [...(type.stateProperty === null ? [] : [type.stateProperty]), ...type.keyProperties];
  const seen = new Set<string>();
  return keys.flatMap((key) => {
    if (seen.has(key)) return [];
    seen.add(key);
    const text = valueText(node.properties.find((property) => property.key === key)?.value);
    return text === undefined ? [] : [text];
  });
}

/** One value of a hit's detail line: its text as shown, and the label when the gate cut it or left it out. */
export interface SummaryPart {
  /** The key of the property the value is of. */
  readonly key: string;
  readonly text: string;
  readonly cut?: { readonly limit: number };
  readonly leftOut?: true;
}

/** The same values as `summaryOf`, each with its cut label: a cut text ends in "…", a value left out has no text, and a masked value is the mask with no label. */
export function summaryPartsOf(node: GraphNode, type: EntityTypeProfile | undefined): readonly SummaryPart[] {
  if (type === undefined) return [];
  const keys = [...(type.stateProperty === null ? [] : [type.stateProperty]), ...type.keyProperties];
  const seen = new Set<string>();
  return keys.flatMap((key): SummaryPart[] => {
    if (seen.has(key)) return [];
    seen.add(key);
    const property = node.properties.find((candidate) => candidate.key === key);
    const cut = property?.masked === true ? undefined : property?.truncated;
    if (property !== undefined && cut !== undefined) {
      const text = valueText(property.value);
      return text === undefined ? [{ key, text: '', cut, leftOut: true }] : [{ key, text: cutText(text), cut }];
    }
    const text = valueText(property?.value);
    return text === undefined ? [] : [{ key, text }];
  });
}
