import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import type { RelationshipLook } from '../canvas/relationship-look.js';
import type { Position } from '../state/presentation-state.js';
import type { Scene, SceneEntity, SceneRelationship } from '../canvas/scene.js';
import { elementKey } from '../state/keys.js';
import type { LoadedGraph } from '../state/loaded-graph.js';
import { BY_ENTITY_TYPE, groupName, type Group } from './group-model.js';
import { clearOfFixed } from '../canvas/incremental-layout.js';
import { cardKey, groupIdOfCard, mergedKey } from './group-keys.js';
import { cardDetail, cardSaid, memberSaid, mergedChip, mergedSaid, pillLines } from './group-words.js';

const LOADED = (count: number): string => `${count} loaded`;
const NAME_FALLBACK = 'Group';

const CARD_CLEARANCE = 170;

/** The place moved straight away from the nearest of the others until it is `CARD_CLEARANCE` from it, so that the line between a card and its neighbour is long enough for its chip. */
function awayFrom(place: Position, others: readonly Position[]): Position {
  let nearest: Position | undefined;
  for (const other of others) if (nearest === undefined || Math.hypot(other.x - place.x, other.y - place.y) < Math.hypot(nearest.x - place.x, nearest.y - place.y)) nearest = other;
  if (nearest === undefined) return place;
  const distance = Math.hypot(place.x - nearest.x, place.y - nearest.y);
  if (distance >= CARD_CLEARANCE) return place;
  const [dx, dy] = distance === 0 ? [0, 1] : [(place.x - nearest.x) / distance, (place.y - nearest.y) / distance];
  return { x: nearest.x + dx * CARD_CLEARANCE, y: nearest.y + dy * CARD_CLEARANCE };
}

/** A relationship that ends at a card keeps its line and carries its name only in the tip, and its count with the quality label when it is an aggregate (the badge): the captions of several lines between the same two ends would sit on each other and on the cards, and the chip of a merged relationship is the only caption the frame shows. */
function withoutCaption(look: RelationshipLook): RelationshipLook {
  const { label, ...rest } = look;
  const tip = look.tip ?? label;
  return { ...rest, label: undefined, ...(tip === undefined ? {} : { tip }) };
}

interface Card {
  readonly entity: SceneEntity;
  readonly name: string;
  readonly loaded: number;
  /** The selected members it keeps off the drawing. */
  readonly selected: number;
}

/** A card with what it holds of the selection: its pill, its tip and what the walk says of it. */
function marked(card: Card, inside: number): { readonly entity: SceneEntity; readonly said: string } {
  const { entity, name, loaded, selected } = card;
  const said = cardSaid(name, LOADED(loaded), selected, inside);
  if (pillLines(selected, loaded, inside).length === 0 || entity.group === undefined) return { entity, said };
  const look = { ...entity.look, tip: { title: name, detail: cardDetail(LOADED(loaded), selected, inside) } };
  return { entity: { ...entity, look, group: { ...entity.group, ...(selected === 0 ? {} : { selected }), ...(inside === 0 ? {} : { inside }) } }, said };
}

/** The scene with its groups applied: a collapsed group is one card at the centre of its drawn members (moved to the nearest free place when that would put it on another entity or card), its members and the relationships between them are not drawn, the relationships to it are drawn from the card and merged as the rule of the feature says, and an expanded group is its members as they are. What is not drawn names its stand-in, and the card or merged line says what of the selection it holds. `walkAt` is the element the walk is at, which may be one that is not drawn. Nothing is written to the state: the members keep their places. */
export function groupScene(scene: Scene, graph: LoadedGraph, groups: readonly Group[], profile: SourceProfile | undefined, walkAt?: string): Scene {
  if (groups.length === 0) return scene;
  const nodes = new Map<string, GraphNode>(graph.nodes.map((node) => [elementKey(node.ref), node]));
  const drawn = new Map(scene.entities.map((entity) => [entity.id, entity]));
  const collapsedOf = new Map<string, Group>();
  for (const group of groups) if (group.collapsed) for (const member of group.members) if (!collapsedOf.has(member)) collapsedOf.set(member, group);

  const cards = new Map<string, SceneEntity>();
  for (const group of groups) {
    if (!group.collapsed) continue;
    const visible = group.members.map((member) => drawn.get(member)).filter((entity): entity is SceneEntity => entity !== undefined && collapsedOf.get(entity.id) === group);
    if (visible.length === 0) continue;
    const centre = { x: visible.reduce((sum, entity) => sum + entity.position.x, 0) / visible.length, y: visible.reduce((sum, entity) => sum + entity.position.y, 0) / visible.length };
    const type = group.by === BY_ENTITY_TYPE ? nodes.get(group.members[0] ?? '')?.ref.entityType : undefined;
    const iconKey = (type === undefined ? undefined : profile?.entityTypes.find((entry) => entry.type === type)?.icon) ?? 'generic';
    const name = groupName(group, nodes, profile) ?? NAME_FALLBACK;
    cards.set(group.id, { id: cardKey(group.id), position: centre, look: { iconKey, line1: name, line2: LOADED(group.members.length) }, group: { id: group.id, count: group.members.length } });
  }
  const kept = scene.entities.filter((entity) => !collapsedOf.has(entity.id));
  const fixed = new Map(kept.map((entity) => [entity.id, entity.position]));
  const apart = new Map([...cards].map(([id, card]) => [id, awayFrom(card.position, [...fixed.values()])]));
  const cleared = clearOfFixed([...cards.keys()], apart, fixed);
  for (const [id, card] of cards) cards.set(id, { ...card, position: cleared.get(id) ?? card.position });
  const representative = (key: string): string => {
    const group = collapsedOf.get(key);
    return group === undefined ? key : (cards.get(group.id)?.id ?? key);
  };
  const hiddenByGroup = (key: string): boolean => collapsedOf.has(key);
  const standIns = new Map<string, string>();
  for (const [member] of collapsedOf) if (drawn.has(member)) standIns.set(member, representative(member));

  // an aggregate node ("not loaded") of a collapsed member goes with it
  const goneAggregates = new Set<string>();
  for (const relationship of scene.relationships) {
    if (relationship.remainder !== true || !hiddenByGroup(relationship.from)) continue;
    goneAggregates.add(relationship.to);
    standIns.set(relationship.to, representative(relationship.from));
  }

  const inside = new Map<string, number>();
  /** The words for each card and merged line the walk can stand on. */
  const said = new Map<string, string>();
  const nameOf = (key: string): string => cards.get(groupIdOfCard(key) ?? '')?.look.line1 ?? nodes.get(key)?.display.title ?? '';
  const merged = new Map<string, SceneRelationship[]>();
  const relationships: SceneRelationship[] = [];
  for (const relationship of scene.relationships) {
    if (relationship.remainder === true) {
      if (!hiddenByGroup(relationship.from)) relationships.push(relationship);
      continue;
    }
    const from = representative(relationship.from);
    const to = representative(relationship.to);
    if (from === to && from !== relationship.from) {
      standIns.set(relationship.id, from);
      if (scene.selection.has(relationship.id)) inside.set(from, (inside.get(from) ?? 0) + 1);
      continue;
    }
    if (from === relationship.from && to === relationship.to) {
      relationships.push(relationship);
      continue;
    }
    if (relationship.look.aggregate && relationship.look.single !== true) {
      relationships.push({ ...relationship, from, to, look: withoutCaption(relationship.look) });
      continue;
    }
    const mergeKey = JSON.stringify([from, to, relationship.look.label, relationship.look.origin]);
    merged.set(mergeKey, [...(merged.get(mergeKey) ?? []), { ...relationship, from, to }]);
  }
  for (const [mergeKey, held] of merged) {
    const [first] = held;
    if (first === undefined) continue;
    if (held.length === 1) {
      relationships.push({ ...first, look: withoutCaption(first.look) });
      continue;
    }
    const id = mergedKey([mergeKey]);
    const chosen = held.filter((entry) => scene.selection.has(entry.id)).length;
    for (const entry of held) standIns.set(entry.id, id);
    const count = `×${held.length}`;
    const chip = mergedChip(held.length, chosen);
    relationships.push({ id, from: first.from, to: first.to, look: { aggregate: true, origin: first.look.origin, label: chip, badge: chip, tip: `${first.look.label ?? ''} ${count}`.trim(), ...(held.some((entry) => entry.look.touched === true) ? { touched: true as const } : {}), ...(chosen === 0 ? {} : { holdsSelected: true as const }) } });
    said.set(id, mergedSaid(first.look.label ?? '', held.length, nameOf(first.from), nameOf(first.to), chosen));
  }

  const drawnCards = [...cards].map(([group, entity]) => {
    const members = entity.group?.count ?? 0;
    const selected = [...scene.selection].filter((key) => collapsedOf.get(key)?.id === group).length;
    return marked({ entity, name: entity.look.line1, loaded: members, selected }, inside.get(entity.id) ?? 0);
  });
  for (const card of drawnCards) said.set(card.entity.id, card.said);
  const entities: SceneEntity[] = [...scene.entities.filter((entity) => !hiddenByGroup(entity.id) && !goneAggregates.has(entity.id)), ...drawnCards.map((card) => card.entity)];

  const asked = walkAt ?? scene.focused;
  const standing = asked === undefined ? undefined : (standIns.get(asked) ?? asked);
  const focused = [...entities, ...relationships].some((item) => item.id === standing) ? standing : undefined;
  const held = asked === undefined ? undefined : collapsedOf.get(asked);
  const holder = drawnCards.find((card) => card.entity.group?.id === held?.id)?.entity;
  const walkSaid =
    asked !== undefined && holder?.group !== undefined
      ? memberSaid(nameOf(asked), holder.look.line1, holder.group.selected ?? 0, holder.group.count)
      : focused === undefined
        ? undefined
        : said.get(focused);
  return { ...scene, entities, relationships, standIns, focused, ...(walkSaid === undefined ? {} : { walkSaid }) };
}
