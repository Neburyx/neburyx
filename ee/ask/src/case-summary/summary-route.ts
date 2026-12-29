import { ExtensionRefusal, summaryRequestSchema, summaryResponseSchema, type CaseSummaryAuditDetail, type ExtensionRequest, type ExtensionRoute, type SummaryRequest, type SummaryResponse, sourceVersionNow, rethrowRulesFailure } from '@neburyx/contracts';
import { shownRefs } from '../shown-refs.js';
import { gateClientOf } from '@neburyx/ee-ai-runtime';
import { isAuditUnavailableError } from '../audit-unavailable.js';
import { refusalFactsOf, refusalRowOf, type RefusalRecorder } from '../audit-refusal.js';
import { readUnderDecision } from './read-under.js';
import type { TokenKeys } from './token-keys.js';
import { SUMMARY_CLOSING_ACTION, SummaryHandled, auditInvestigationOf, elementCountOf, elementsHashOf } from './summarizer.js';

const SUMMARY_URL = '/v1/summary';
const SUMMARY_READ_AUDIT_ACTION = 'ai.case-summary.read';

type EarlyOutcome = 'tooLarge' | 'read-failed' | 'cancelled' | 'error' | 'unavailable';

/** Records the closing event of a click that ended in the route, before or around the summarizer. The event is queued: a refusal or a failure the route is passing on keeps its own answer, whatever becomes of the event. */
async function closeEarly(request: ExtensionRequest, role: 'administrator' | 'investigator', body: SummaryRequest, outcome: EarlyOutcome, keys: TokenKeys | undefined): Promise<void> {
  const summarizer = request.caseSummarizer;
  if (summarizer.recordEarlyEnd !== undefined) {
    try {
      await summarizer.recordEarlyEnd({ actorId: request.principalId, actorRole: role, traceId: request.traceId, request: body, outcome });
    } catch (error) {
      // only a summarizer with no store or no sink to record to says so: a record that cannot be written is queued, counted and logged, and never reaches here
      if (isAuditUnavailableError(error)) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
      throw error;
    }
    return;
  }
  const detail: CaseSummaryAuditDetail = { elements: elementCountOf(body), ...(keys === undefined ? {} : { elementsSha256: elementsHashOf(keys, body) }), calls: 0, outcome };
  // the application queues the event and counts and logs its own failures
  await request.audit
    .record({ actorId: request.principalId, actorRole: role, action: SUMMARY_CLOSING_ACTION, result: outcome === 'tooLarge' ? 'refused' : 'failed', sourceId: body.sourceId, ...auditInvestigationOf(body.investigationId), traceId: request.traceId, detail: { summary: detail } })
    .catch(() => undefined);
}

/** Whether two catalogs of one mapping name the same: each is made by the same functions, so the same view gives the same text. */

/** Drafts the summary of the view the request names, through the application's `CaseSummarizer`; the Community default and a summarizer that is not available both answer that the feature is not in this edition. */
export function createSummaryRoute(options: { readonly refusals?: RefusalRecorder; readonly tokenKeys?: () => TokenKeys | undefined } = {}): ExtensionRoute {
  return {
    method: 'POST',
    url: SUMMARY_URL,
    refusalAction: SUMMARY_READ_AUDIT_ACTION,
    permission: 'principal',
    capability: 'ai',
    requestSchema: summaryRequestSchema,
    responseSchema: summaryResponseSchema,
    answerTags: 'body',
    idempotent: {
      sourceOf: (body) => summaryRequestSchema.parse(body).sourceId,
      recheck: async (request) => {
        if (request.principalRole !== 'administrator' && request.principalRole !== 'investigator') return false;
        const { investigationReadable } = gateClientOf(request);
        if (!request.caseSummarizer.availability().available || investigationReadable === undefined) return 'unavailable';
        const body = summaryRequestSchema.parse(request.body);
        try {
          await investigationReadable(body.investigationId, body.sourceId);
          return true;
        } catch (error) {
          rethrowRulesFailure(error);
          // the source was judged before this: what is left is an investigation gone or changed, which is no refusal of access
          return 'unavailable';
        }
      },
      retryable: (answer) => summaryResponseSchema.safeParse(answer).data?.status === 'failed' || summaryResponseSchema.safeParse(answer).data?.status === 'timeLimit',
      restricted: (body, answer) => {
        const stored = summaryResponseSchema.safeParse(answer).data;
        // refused for the number of references alone, before anything was read
        if (stored?.status === 'tooLarge' && stored.limit === 'elements') return { entities: [], relationships: [] };
        const { entities, edges, aggregates, derived } = summaryRequestSchema.parse(body);
        return { entities, relationships: [...edges, ...aggregates, ...derived] };
      },
    },
    async handler(request): Promise<SummaryResponse> {
      const role = request.principalRole;
      if (role !== 'administrator' && role !== 'investigator') throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
      const { caseSummarizer } = request;
      const sent = summaryRequestSchema.parse(request.body);
      // what the person's view does not hold is taken out before anything counts it, reads it or says it could not be read
      const body = { ...sent, ...shownRefs(sent, request.hiddenTypes?.(sent.sourceId)) };
      if (!caseSummarizer.availability().available) {
        await closeEarly(request, role, body, 'unavailable', options.tokenKeys?.());
        throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
      }
      const refs = { entities: body.entities, edges: body.edges, aggregates: body.aggregates, derived: body.derived };
      const elements = refs.entities.length + refs.edges.length + refs.aggregates.length + refs.derived.length;
      if (elements > caseSummarizer.maxElements) {
        await closeEarly(request, role, body, 'tooLarge', options.tokenKeys?.());
        return { status: 'tooLarge', limit: 'elements', elements, cap: caseSummarizer.maxElements };
      }
      const { readElements } = gateClientOf(request);
      if (readElements === undefined) throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
      // asked before the read: the draft is bound to the decision it started under, and without one nothing is read
      const policyVersion = await sourceVersionNow(request, body.sourceId).catch(async (fault: unknown) => {
        await closeEarly(request, role, body, 'read-failed', options.tokenKeys?.());
        throw fault;
      });
      const unbound = async (): Promise<ExtensionRefusal> => {
        await closeEarly(request, role, body, 'read-failed', options.tokenKeys?.());
        return new ExtensionRefusal({ code: 'ACCESS_DENIED' });
      };
      // a source the person may not read is left to the read, which refuses it as it always has and reads nothing
      if (policyVersion === undefined) {
        // asked again: a fault of the check is let through as it is, so that it is not told as a lost grant
        const readable = await request.sourceReadable?.(body.sourceId).catch(async (error: unknown) => {
          await closeEarly(request, role, body, 'read-failed', options.tokenKeys?.());
          throw error;
        });
        if (readable !== false) throw await unbound();
      }
      let reading;
      try {
        reading = await readElements({ investigationId: body.investigationId, sourceId: body.sourceId, mask: body.mask === true }, refs);
      } catch (error) {
        await closeEarly(request, role, body, request.signal.aborted ? 'cancelled' : 'read-failed', options.tokenKeys?.());
        throw error;
      }
      if (policyVersion === undefined) throw await unbound();
      // the elements, the names that go with them and the version the draft is bound to are of one decision: what changed since the request began ends it, with nothing sent to the model
      const under = reading.readUnder;
      if (under === undefined || !readUnderDecision(reading, request, body.sourceId, policyVersion)) {
        await closeEarly(request, role, body, 'read-failed', options.tokenKeys?.());
        throw new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
      }
      const confirm = async (): Promise<void> => {
        if ((await request.sourceReadable?.(body.sourceId)) !== false) return;
        // the person look of the answer does not run for a refusal, so the route records this one
        await request.audit
          .record({ actorId: request.principalId, actorRole: role, action: SUMMARY_READ_AUDIT_ACTION, result: 'denied', sourceId: body.sourceId, ...auditInvestigationOf(body.investigationId), traceId: request.traceId })
          .catch(() => undefined);
        throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
      };
      try {
        return await caseSummarizer.summarize({ actorId: request.principalId, actorRole: role, traceId: request.traceId, policyVersion, request: body, reading, hiddenNames: under.hiddenTypes?.names, confirmPerson: request.confirmPerson, confirm }, request.signal);
      } catch (error) {
        if (isAuditUnavailableError(error)) {
          await options.refusals?.record({ facts: refusalFactsOf(error), closing: refusalRowOf(request, SUMMARY_CLOSING_ACTION, { sourceId: body.sourceId, ...auditInvestigationOf(body.investigationId) }) });
          throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
        }
        if (error instanceof SummaryHandled) throw error.handled;
        await closeEarly(request, role, body, request.signal.aborted ? 'cancelled' : 'error', options.tokenKeys?.());
        throw error;
      }
    },
  };
}
