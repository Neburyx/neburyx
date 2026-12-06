import { createEvidenceStore, getElementsOperation, getElementsTool } from '@neburyx/ee-assistant-agent';
import type { AuditSink } from '@neburyx/contracts';
import { gateClientOf } from '@neburyx/ee-ai-runtime';
import { ceilingsOf, CEILING_LIMITS } from './host-ceilings.js';
import type { AssistantSettings } from './settings.js';
import type { StarterOffer } from './starter-turn.js';

/**
 * The starter tools the application offers the live turn, over the host dispatch: the read of elements by key. The turn's own steps and rows are the dispatch's run ceilings, so these are the ceilings beyond them; a source
 * the turn has no settings for is offered none.
 */
export function productStarterOffer(parts: { readonly settings: () => AssistantSettings | undefined; readonly durable: () => AuditSink | undefined; readonly rowsAllowed: (settings: AssistantSettings, sourceId: string) => number | undefined }): StarterOffer {
  return {
    tools: () => [],
    operations: () => [getElementsOperation()],
    bindings: { get_elements: { operation: 'get_elements' } },
    reads: (scope) => {
      // offered only where the gate can read elements for the turn's scope and authorize the source and, for an investigation, the investigation
      const gate = gateClientOf(scope.request);
      const elementsRead = scope.investigationId === undefined ? gate.readSourceElements : gate.readElements;
      if (elementsRead === undefined || gate.sourceReadable === undefined || (scope.investigationId !== undefined && gate.investigationReadable === undefined)) return [];
      // each turn keeps its own evidence of what the tool read, and the tool refuses to read when the turn's audit writer is gone
      const store = createEvidenceStore(parts.durable);
      const elements = getElementsTool({ sourceId: scope.sourceId, record: store.record });
      return [{ spec: elements.spec, wrap: elements.wrap, counts: elements.counts, operation: 'get_elements', rowsAtMost: (args) => (Array.isArray(args.entities) ? args.entities.length : 0) + (Array.isArray(args.relationships) ? args.relationships.length : 0) }];
    },
    ceilings: (sourceId) => {
      const settings = parts.settings();
      if (settings === undefined) throw new Error('the assistant has no settings');
      return ceilingsOf(settings, parts.rowsAllowed(settings, sourceId));
    },
    limits: CEILING_LIMITS,
  };
}
