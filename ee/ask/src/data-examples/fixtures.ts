import type { AskPatternListing, AskSourceFolder, GraphEdge, GraphNode, SummaryReading } from '@neburyx/contracts';

/** What stands in an example where a file of the operator's stands in a real request. */
export const EXAMPLE_PLACEHOLDERS = {
  classification: '[your classification instructions]',
  summaryPrompt: '[your case summary prompt]',
  typology: '[your typology]',
} as const;

export const EXAMPLE_QUESTION = 'Which groups is item-1 a member of?';

export const EXAMPLE_SOURCE: AskSourceFolder = { classification: { text: EXAMPLE_PLACEHOLDERS.classification, sha256: '' }, intents: [] };

export const EXAMPLE_PATTERNS: AskPatternListing = {
  offers: [
    {
      id: 'example',
      version: 1,
      name: 'Shared groups',
      projection: { kind: 'definition', anchorType: 'item', startingEntity: 'asked', steps: [{ relationshipTypes: ['MEMBER_OF'], direction: 'out', arrivesAt: 'group', conditions: [{ on: 'neighbor', kind: 'eq' }], windowed: false }] },
    },
  ],
  cut: false,
};

const SOURCE_ID = 'example';
const authorization = { canInspect: true, canExport: true };
const ref = (entityType: string, stableId: string) => ({ sourceId: SOURCE_ID, entityType, stableId });

const node = (entityType: string, stableId: string, title: string, properties: GraphNode['properties']): GraphNode => ({ ref: ref(entityType, stableId), display: { title, type: entityType }, properties, qualityFlags: [], provenanceRefs: [], authorization });

const MEMBERSHIP: GraphEdge = {
  ref: { sourceId: SOURCE_ID, type: 'MEMBER_OF', from: 'item-1', to: 'group-1', stableId: 'membership-1' },
  from: ref('item', 'item-1'),
  to: ref('group', 'group-1'),
  type: 'MEMBER_OF',
  direction: 'from-to',
  semantics: 'stored',
  observedAt: '2026-01-15',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
};

export const EXAMPLE_READING: SummaryReading = {
  nodes: [
    node('item', 'item-1', 'Example item', [
      { key: 'colour', value: 'blue', dataClass: 'text', masked: false },
      { key: 'reference', value: '••••42', dataClass: 'text', masked: true },
    ]),
    node('group', 'group-1', 'Example group', []),
  ],
  edges: [MEMBERSHIP],
  unresolved: 0,
  omitted: false,
  notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' },
  uncounted: 0,
};
