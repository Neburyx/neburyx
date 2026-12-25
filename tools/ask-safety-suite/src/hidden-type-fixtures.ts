import type { ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { plainNode } from '../../../services/api/src/testing/entity-fixtures.js';

/** A type a mapping file hides from an Investigator, with a type name, a label, a display name, a property and a relationship of its own, so that any one of them is found where it is sent or shown. */
export const SPROCKET = { type: 'sprocket', label: 'Cogwheel', stable_id: 'sprocketRef', search: ['sprocketRef', 'toothCount'], display: { name: 'Flywheel' }, property_display: { toothCount: { label: 'Tooth tally' } } };

export const MESHES_WITH = { type: 'MESHES_WITH', from: 'widget', to: 'sprocket' };

export const HIDES_SPROCKET = { investigator: { entities: [SPROCKET.type], relationships: [MESHES_WITH.type] } };

export const HIDDEN_WORDS = /sprocket|cogwheel|flywheel|tooth[\s_-]*(count|tally)|meshes[\s_-]*with/iu;

/** A question of the folder over the hidden type. Its label names it too: the label is part of the question, so it goes where the question goes. */
export const SPROCKET_INTENT = { label: 'Sprocket holders', parameters: ['id'], template: 'linked-entities', settings: { ref: { entityType: 'widget', stableId: '$id' }, targetType: SPROCKET.type, via: [MESHES_WITH.type] } };

const START = plainNode(['Widget'], { widgetId: 'W-1', ownerName: 'Ana Silva' }, '4:s:W-1');

/** What the scripted source answers the question over the hidden type with: its start exists and nothing is linked to it. */
export function sprocketRead(templateId: string): ExecuteOutcome | undefined {
  if (templateId === 'linked-entities-count') return { status: 'rows', rows: [{ matches: 0, anchorBounded: false, skipped: false, bounded: false, stopListed: false, supernodes: 0, frontierBounded: false, supernodeSkipped: false }] };
  return templateId === 'linked-entities' ? { status: 'rows', rows: [{ a: START }] } : undefined;
}
