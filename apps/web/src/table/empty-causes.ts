import { elementKey, edgeKey } from '../state/keys.js';
import { partitionEdges, type LoadedGraph } from '../state/loaded-graph.js';

/** Why loaded items are not on the canvas, in the order the controls are offered. */
export interface Causes {
  readonly filtered: boolean;
  readonly focus: boolean;
  /** How many loaded entities are hidden, when one hidden by hand leaves out some of what is asked about. */
  readonly hidden: number;
  /** Whether Show only these hid some of what is asked about. */
  readonly step: boolean;
}

export interface LeftOut {
  readonly hidden: ReadonlySet<string>;
  /** Those of the hidden that the standing Show only these step hid. */
  readonly step: ReadonlySet<string>;
  readonly filtered: ReadonlySet<string>;
  readonly outside: ReadonlySet<string>;
  /** The relationships left out by their own type, the time window or a condition on them. */
  readonly relationships: (key: string, type: string) => boolean;
}

/** Why none of the loaded entities is shown: a hidden entity counts as hidden only, by hand or by the step, then one outside the focus, then one a filter leaves out, as the scope lines count them. */
export function entityCauses(graph: LoadedGraph, left: LeftOut): Causes {
  const loaded = graph.nodes.map((node) => elementKey(node.ref));
  const hidden = loaded.filter((key) => left.hidden.has(key));
  return {
    filtered: loaded.some((key) => left.filtered.has(key) && !left.hidden.has(key) && !left.outside.has(key)),
    focus: loaded.some((key) => left.outside.has(key)),
    hidden: hidden.some((key) => !left.step.has(key)) ? hidden.length : 0,
    step: hidden.some((key) => left.step.has(key)),
  };
}

/** Why none of the loaded relationships that could be drawn is shown; nothing when none could be, because none is loaded or each has an end that is not loaded. */
export function relationshipCauses(graph: LoadedGraph, left: LeftOut): Causes | undefined {
  const drawable = partitionEdges(graph).drawable;
  if (drawable.length === 0) return undefined;
  let filtered = false;
  let focus = false;
  let hiddenByHand = false;
  let hiddenByStep = false;
  for (const edge of drawable) {
    const ends = [elementKey(edge.from), elementKey(edge.to)];
    const hidden = ends.filter((key) => left.hidden.has(key));
    if (hidden.length > 0) {
      hiddenByHand ||= hidden.some((key) => !left.step.has(key));
      hiddenByStep ||= hidden.some((key) => left.step.has(key));
    } else if (ends.some((key) => left.outside.has(key))) focus = true;
    else if (ends.some((key) => left.filtered.has(key)) || left.relationships(edgeKey(edge.ref), edge.type)) filtered = true;
  }
  return { filtered, focus, hidden: hiddenByHand ? graph.nodes.filter((node) => left.hidden.has(elementKey(node.ref))).length : 0, step: hiddenByStep };
}
