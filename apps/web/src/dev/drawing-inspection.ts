import type { Inspection } from '../canvas/scene.js';
import { isEdgeKey, nodeRefOfKey } from '../state/keys.js';

/** The inspection with what each card and merged line stands for: a card's members and the relationships inside it, a line's relationships, from the scene's stand-ins. */
export function withStandIns(inspection: Inspection, standIns: ReadonlyMap<string, string>): Inspection {
  const standingFor = (id: string, relationships: boolean): string[] => [...standIns].filter(([key, at]) => at === id && (relationships ? isEdgeKey(key) : nodeRefOfKey(key) !== undefined)).map(([key]) => key);
  return {
    ...inspection,
    cards: inspection.cards.map((card) => ({ ...card, members: standingFor(card.id, false), inside: standingFor(card.id, true) })),
    edges: inspection.edges.map((line) => ({ ...line, standsFor: standingFor(line.id, true) })),
  };
}
