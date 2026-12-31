import { patternDefinitionSchema, withinMinutesOf, type Count, type PatternRunResponse } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import { isNormalizedPattern } from '../gate/normalize/pattern.js';
import { patternTemplate } from '../gate/templates/pattern.js';
import { patternNoticesOf, patternCountQualityOf } from '../gate/templates/pattern-notices.js';
import { patternRequestOf } from '../gate/templates/pattern-request.js';
import { viewChanged } from '../gate/planned-from.js';
import type { Gate, GateRequest, PlannedFrom } from '../gate/types.js';
import { continueLimitOf, gateRun, probeEstimateOf } from '../graph/template-run-service.js';
import { defaultTemplateProbes, type TemplateProbe } from '../graph/template-probes.js';
import { expandWindowInstantsOf } from '../graph/expand-window.js';
import type { SourceAccess } from '../investigations/source-access.js';
import type { Principal } from '../seams/seams.js';
import { validatePattern } from './validate.js';
import { typesNamedBy } from './named-types.js';

const PATTERN_SCOPE = 'template:pattern';

export interface PatternRunCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly definition: unknown;
  readonly anchor: { readonly entityType: string; readonly stableId: string };
  readonly limit?: number | undefined;
  readonly mask: boolean;
  /** Continue a run that stopped as heavy: no estimate is read and the page is at most the continue size. */
  readonly continue?: boolean | undefined;
  /** The cursor of the page before: this page reads no estimate, never stops as heavy, and its count is a lower bound. */
  readonly cursor?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  /** The access the caller's own checks were made under: a run that finds another reads nothing and answers `CONFLICT`. */
  readonly plannedFrom?: PlannedFrom;
  /** Reads the person again once the run is planned and before anything of it is read; rejects when their access has changed. */
  readonly confirmPerson?: (() => Promise<void>) | undefined;
}

export interface PatternRunService {
  run(call: PatternRunCall): Promise<PatternRunResponse>;
}

/**
 * Runs a definition for an anchor through the gate. The order is fixed and nothing is read before it is settled: the access to the source; the anchor's type against the definition's; the definition against the source's
 * mapping (a problem is `INVALID_REQUEST`, and the one problem of more steps than the source allows is `QUERY_BUDGET_EXCEEDED` with the cap); then the estimate, when the pattern template has a probe and the run is not a continue; then
 * the run, one gate call of the `pattern` template. A relative window is read as whole UTC days (as an expansion's is), so that the window, which the cursor of every page binds, is the same for every request of one UTC day. A
 * request with a cursor reads no estimate and is never a heavy stop; the count of its page is a lower bound, never exact, because the total is not known. The answer's count is labelled by what the read did, and its notices are the ones the preview and the compiler follow.
 */
export function createPatternRunService(deps: { readonly gate: Gate; readonly access: SourceAccess; readonly now?: () => Date; readonly probes?: ReadonlyMap<string, TemplateProbe> }): PatternRunService {
  const now = deps.now ?? (() => new Date());
  const probes = deps.probes ?? defaultTemplateProbes();
  return {
    async run(call) {
      const asked = { traceId: call.traceId, principal: call.principal, sourceId: call.sourceId, auditAction: patternTemplate.auditAction };
      const { view, policyVersion, masksValues } = await deps.access.requireView({ ...asked, rate: 'count' });
      const named = typesNamedBy(call.definition);
      deps.access.noteHidden(asked, view, { ...named, entityTypes: [...named.entityTypes, call.anchor.entityType] });
      const { source, allowlist } = view;
      const masked = masksValues(call.mask);
      const planned = { restriction: view.restriction, mask: masked, policyVersion };
      // before anything is validated against the view: a definition is never called invalid for what the person lost while it was asked
      if (call.plannedFrom !== undefined && viewChanged(call.plannedFrom, planned)) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
      const claimed = typeof call.definition === 'object' && call.definition !== null && 'anchorType' in call.definition ? call.definition.anchorType : undefined;
      if (typeof claimed === 'string' && claimed !== call.anchor.entityType) throw new AppError('INVALID_REQUEST');
      const problems = validatePattern(call.definition, source, { mask: masked });
      if (problems.length > 0) {
        if (problems.every((problem) => problem.code === 'too-many-hops' || problem.code === 'cycle-too-long')) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxHops: source.budgets.maxHops });
        // named only when masked conditions are all that is wrong: beside any other problem, a limit of the source included, the refusal is a plain one
        const property = problems.every((problem) => problem.code === 'personal-data-masked') ? problems[0]?.property : undefined;
        throw new AppError('INVALID_REQUEST', property === undefined ? undefined : { reason: 'pattern-masked-condition', property });
      }
      const definition = patternDefinitionSchema.parse(call.definition);
      if (definition.anchorType !== call.anchor.entityType) throw new AppError('INVALID_REQUEST');
      const at = now();
      const params = {
        anchorType: definition.anchorType,
        stableId: call.anchor.stableId,
        steps: definition.steps.map((step) => ({
          relationshipTypes: step.relationshipTypes,
          direction: step.direction,
          arrivesAt: step.arrivesAt,
          ...(step.conditions === undefined ? {} : { conditions: step.conditions }),
          ...(step.after === undefined ? {} : { after: step.after }),
          ...(step.within === undefined ? {} : { withinMinutes: withinMinutesOf(step.within) }),
          ...(step.fan === undefined ? {} : { fan: step.fan }),
          ...(step.closesAtAnchor === undefined ? {} : { closesAtAnchor: step.closesAtAnchor }),
          ...(step.window === undefined ? {} : expandWindowInstantsOf(step.window, at)),
        })),
      };
      // a page above the source's `max_page` is refused by the run's own gate call before anything is read, so the estimate is not read first
      const aboveMaxPage = call.limit !== undefined && call.limit > source.budgets.maxPage;
      const limit = call.continue === true && !aboveMaxPage ? continueLimitOf(call.limit, source) : (call.limit ?? source.budgets.defaultPage);
      const run: GateRequest = { traceId: call.traceId, principal: call.principal, sourceId: call.sourceId, templateId: patternTemplate.id, params, limit, mask: call.mask, plannedFrom: planned, ...(call.cursor === undefined ? {} : { cursor: call.cursor }), ...(call.signal === undefined ? {} : { signal: call.signal }) };
      const probe = call.continue === true || call.cursor !== undefined || aboveMaxPage ? undefined : probes.get(patternTemplate.id);
      await call.confirmPerson?.();
      if (probe !== undefined) {
        const { estimate, heavy, threshold, notices } = await probeEstimateOf(deps.gate, run, params, probe, view.warningThreshold, allowlist, `${PATTERN_SCOPE}:estimate`);
        if (heavy) return { status: 'heavy', templateVersion: patternTemplate.version, estimate, threshold, continueLimit: continueLimitOf(call.limit, source), notices: [...notices], warnings: [] };
      }
      const page = await gateRun(deps.gate, run);
      const [item] = page.items;
      if (item === undefined || !isNormalizedPattern(item) || !item.anchorFound) throw new AppError(item === undefined || isNormalizedPattern(item) ? 'NOT_FOUND' : 'INTERNAL_ERROR');
      const shown = new Set(item.nodes.map((node) => `${node.ref.entityType}\u0000${node.ref.stableId}`));
      const matches = item.matches
        .filter((entry) => shown.has(`${entry.match.entityType}\u0000${entry.match.stableId}`))
        .map((entry) => ({ match: entry.match, hops: entry.hops, through: [...entry.through], relationships: entry.relationships.map((hop) => ({ ...hop, relationshipType: hop.relationshipType === '' ? null : hop.relationshipType })) }));
      const count: Count = { value: matches.length, quality: call.cursor === undefined ? patternCountQualityOf(item, page.hasMore) : 'lowerBound', scope: PATTERN_SCOPE };
      return {
        status: 'ok',
        templateVersion: patternTemplate.version,
        count,
        matches,
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        nodes: [...item.nodes],
        edges: [...item.edges],
        notices: patternNoticesOf({ ...item, bounded: item.bounded || page.cursorWithheld === true }, patternRequestOf(allowlist, params)),
        warnings: [...item.warnings],
      };
    },
  };
}
