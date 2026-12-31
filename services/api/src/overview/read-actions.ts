/**
 * The actions whose success or partial success means a request of a person read from a source, for "Reads today".
 * Left out on purpose: checks and set-up of a source, the second mark of a read of a sensitive value, calls to a model,
 * deliveries of answers kept from before, and reads of stored graph references, whose action the re-checks of stored
 * answers write too. A test holds every documented action to being counted here or listed there as not counted.
 */
export const READ_ACTIONS: readonly string[] = [
  'entity.load',
  'entity.search',
  'entity.search_context',
  'entity.search_evidence',
  'entity.search_facets',
  'entity.search_related',
  'entity.degree_preview',
  'entity.derived_rule_run',
  'entity.linked_entities_count',
  'entity.linked_entities_run',
  'entity.shared_attribute_count',
  'entity.shared_attribute_run',
  'edge.load',
  'edge.aggregate_sample',
  'edge.aggregate_summary',
  'edge.derived_support',
  'graph.expand',
  'graph.shortest_paths_count',
  'graph.shortest_paths_run',
  'pattern.count',
  'pattern.run',
  'ask.file_query',
  'gate.read',
  'source.link',
];
