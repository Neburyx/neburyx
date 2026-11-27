import type { GraphEdge } from './graph.js';

const INSTANT_SHAPE = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?(?:\[[^\]]*\])?)?$/;

/** The instant a time text names: a zoned time as it is, a local date time or a date as UTC. Anything else, a calendar date that does not exist included, is no usable time. */
export function instantOf(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const shape = INSTANT_SHAPE.exec(text);
  if (shape === null) return undefined;
  const [, date = '', zone] = shape;
  const unzoned = text.replace(/\[[^\]]*\]$/, '');
  const instant = Date.parse(zone === undefined && unzoned !== date ? `${unzoned}Z` : unzoned);
  if (Number.isNaN(instant) || !new Date(Date.parse(`${date}T00:00:00Z`)).toISOString().startsWith(date)) return undefined;
  return instant;
}

/** The first and last instant a relationship was observed, from its own times; `undefined` when it has no usable time. */
export function observedInterval(edge: GraphEdge): readonly [number, number] | undefined {
  const first = instantOf(edge.observedFirst ?? edge.observedAt);
  const last = instantOf(edge.observedLast ?? edge.observedAt);
  const known = first ?? last;
  if (known === undefined) return undefined;
  return [first ?? known, last ?? known];
}
