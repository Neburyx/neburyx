import { createCoverageStore, createEvidenceStore, getElementsOperation, getElementsTool, installAnalysisTools } from '@neburyx/ee-assistant-agent';
import type { AuditSink } from '@neburyx/contracts';
import { gateClientOf } from '@neburyx/ee-ai-runtime';
import { ceilingsOf, CEILING_LIMITS } from './host-ceilings.js';
import { readAnalysisInput } from './analysis-input.js';
import { EDGE_ROLE, NODE_ROLES } from './projection/roles.js';
import { ANALYSIS_POLICY, analysisRunnerOf, type AssistantSettings } from './settings.js';
import type { StarterOffer } from './starter-turn.js';

/**
 * The starter tools the application offers the live turn, over the host dispatch: the read of elements by key, and the analysis tools the source's roles allow. The turn's own steps and rows are the dispatch's run ceilings, so these are the ceilings beyond them; a source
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
      const elements = getElementsTool({ sourceId: scope.sourceId, record: store.record, countsReturned: scope.request.hiddenTypes?.(scope.sourceId) !== undefined });
      return [{ spec: elements.spec, wrap: elements.wrap, counts: elements.counts, operation: 'get_elements', rowsAtMost: elements.rowsAtMost }];
    },
    analysis: ({ scope, dispatch, held }) => {
      // offered only where the turn reads within an investigation through its reader and the gate can authorize the source and the investigation, as for get_elements: the input is read again through the gate, as the investigation's elements
      const settings = parts.settings();
      const { investigationId } = scope;
      const gate = gateClientOf(scope.request);
      if (settings === undefined || investigationId === undefined || gate.readElements === undefined || gate.sourceReadable === undefined || gate.investigationReadable === undefined) return;
      const bound = { sourceId: scope.sourceId, investigationId, mask: scope.mask };
      const { limits } = settings.analysis;
      installAnalysisTools({
        dispatch,
        sourceId: scope.sourceId,
        analysisRoles: scope.request.analysisRoles,
        settings: settings.analysis,
        policy: ANALYSIS_POLICY,
        runner: analysisRunnerOf(settings.analysis),
        readInput: (access) => readAnalysisInput({ request: scope.request, scope: bound, viewKeys: held.viewKeys(), recorded: access.recorded, roles: access.roles, limits: { maxElements: limits.maxElements, maxEdges: limits.maxEdges }, charge: access.charge, release: access.release, signal: access.signal, tool: access.tool }),
        record: { refs: held.refs },
        coverage: createCoverageStore(parts.durable),
        roles: { actorRole: NODE_ROLES.actor, identifierRole: NODE_ROLES.identifier, linkRole: EDGE_ROLE },
        onCollision: 'omit',
      });
    },
    ceilings: (sourceId) => {
      const settings = parts.settings();
      if (settings === undefined) throw new Error('the assistant has no settings');
      return ceilingsOf(settings, parts.rowsAllowed(settings, sourceId));
    },
    limits: CEILING_LIMITS,
  };
}
