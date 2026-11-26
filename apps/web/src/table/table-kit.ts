import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { GraphEdge, GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import { testProfile } from '../dev/test-profile.js';
import { edge, node, ref } from '../state/test-data.js';

export const PACKS = ['banking-fraud', 'insurance-claims'] as const;
export type PackName = (typeof PACKS)[number];

export interface Pack {
  readonly profile: SourceProfile;
  /** The first two entity types of the pack that declare two key properties or more, with the names the mapping gives them. */
  readonly types: readonly [PackType, PackType];
}

interface PackType {
  readonly type: string;
  readonly label: string;
  readonly keys: readonly string[];
}

/** The profile of two entity types of a pack, read from its own mapping file, so the checks name nothing themselves. */
export function packOf(directory: PackName): Pack {
  const mapping = readFileSync(resolve(process.cwd(), '../../domain-packs', directory, 'neburyx.yaml'), 'utf8');
  const found = [...mapping.matchAll(/^\s+- type: (\S+)\n\s+label: (\S+)(?:\n(?!\s+- type:).*)*?\n\s+display: \{[^\n]*key_properties: \[([^\]]+)\]/gm)].map((match): PackType => ({ type: match[1] ?? '', label: match[2] ?? '', keys: (match[3] ?? '').split(',').map((name) => name.trim()) }));
  const [first, second] = found.filter((entry) => entry.keys.length >= 2);
  if (first === undefined || second === undefined) throw new Error(`the pack ${directory} has no two entity types with key properties`);
  const base = testProfile('a', [first.type, second.type]);
  const entityTypes = base.entityTypes.map((entry, at) => {
    const source = at === 0 ? first : second;
    return { ...entry, displayName: source.label, keyProperties: [...source.keys], properties: [...source.keys] };
  });
  return { profile: { ...base, entityTypes }, types: [first, second] };
}

export const textProperty = (key: string, value: unknown, masked = false): GraphProperty => ({ key, value, dataClass: 'text', masked });

export function packNode(id: string, type: string, properties: readonly GraphProperty[] = []): GraphNode {
  return { ...node('a', id), ref: ref('a', type, id), display: { title: `Title ${id}`, type }, properties: [...properties] };
}

export function packEdge(id: string, from: GraphNode, to: GraphNode, observedAt?: string, type = 'link-a'): GraphEdge {
  return { ...edge('a', id, from.ref.stableId, to.ref.stableId), ref: { sourceId: 'a', type, from: from.ref.entityType, to: to.ref.entityType, stableId: id }, type, from: from.ref, to: to.ref, ...(observedAt === undefined ? {} : { observedAt }) };
}
