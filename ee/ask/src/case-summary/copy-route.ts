import { ExtensionRefusal, copyToNotesParamsSchema, copyToNotesRequestSchema, copyToNotesResponseSchema, type AuditEvent, type AuditSink, type CopyToNotesResponse, type ExtensionRequest, type ExtensionRoute, withheldByPolicy, sourceVersionNow, rulesFailureOf } from '@neburyx/contracts';
import { z } from 'zod';
import { storeCopyAttempt } from './notes-delivery.js';
import { NOTES_WORD_LIST_VERSION } from './notes-words.js';
import { auditInvestigationOf } from './summarizer.js';
import { openToken } from './token.js';
import type { TokenKeys } from './token-keys.js';

const COPY_URL = '/v1/investigations/:id/draft/ai-notes';

const COPY_CLOSING_ACTION = 'ai.case-summary.copied';

const LABEL = 'AI-drafted';

/** What the application's refusals for an investigation or a draft that cannot be written come to for the person: they lost the right, so the draft must be generated again. */
const LOST_RIGHT: ReadonlySet<string> = new Set(['NOT_FOUND', 'CONFLICT', 'ACCESS_DENIED']);

/** The application's refusal of a write to a closed or archived investigation: a conflict with its state, not with the person's access. */
const readOnlySchema = z.object({ details: z.object({ reason: z.literal('investigation-read-only') }) });

function codeOf(error: unknown): string | undefined {
  const code: unknown = typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Copies the storable sentences of a draft into the AI notes of the view: the token is the only carrier of the draft, and the copy uses only the forms sealed in it at generation, never converting or checking a
 * sentence again. Every call that has opened its token first stores a detail-free attempt event on the durable writer, even one with nothing to append; with none attached, or when it cannot be stored, the copy is refused with `AUDIT_UNAVAILABLE` before anything is written. A token that is expired, altered, another person's, for another investigation, from another policy version or word list version, or an investigation the caller may not write, is `ACCESS_DENIED`.
 */
export function createCopyToNotesRoute(options: { readonly tokenKeys: () => TokenKeys | undefined; readonly durable: () => AuditSink | undefined }): ExtensionRoute {
  return {
    method: 'POST',
    url: COPY_URL,
    permission: 'principal',
    capability: 'ai',
    params: copyToNotesParamsSchema,
    investigation: { param: 'id', missing: 'ACCESS_DENIED' },
    requestSchema: copyToNotesRequestSchema,
    responseSchema: copyToNotesResponseSchema,
    async handler(request: ExtensionRequest): Promise<CopyToNotesResponse> {
      const role = request.principalRole;
      const keys = options.tokenKeys();
      const { investigation, aiNotes } = request;
      if ((role !== 'administrator' && role !== 'investigator') || keys === undefined || investigation === undefined || aiNotes === undefined || !request.caseSummarizer.availability().available) throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
      const body = copyToNotesRequestSchema.parse(request.body);
      const recordTurnedAway = async (result: 'denied' | 'refused' | 'failed'): Promise<void> => {
        const refusalAudit = request.audit;
        const turnedAway: AuditEvent = { actorId: request.principalId, actorRole: role, action: COPY_CLOSING_ACTION, result, sourceId: investigation.sourceId, ...auditInvestigationOf(investigation.id), traceId: request.traceId };
        await refusalAudit.record(turnedAway).catch(() => refusalAudit.failed?.(turnedAway));
      };
      const turnAway = async (result: 'denied' | 'refused' | 'failed' = 'denied'): Promise<never> => {
        await recordTurnedAway(result);
        throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
      };
      const policyVersion = await sourceVersionNow(request, investigation.sourceId).catch(async (fault: unknown) => {
        await recordTurnedAway('failed');
        throw fault;
      });
      // no version is a lost grant, unless the check of the source fails too: that is a fault and no decision about the person
      if (policyVersion === undefined) {
        return turnAway(
          await request.sourceReadable?.(investigation.sourceId).then(
            () => 'denied' as const,
            async (fault: unknown) => {
              if (rulesFailureOf(fault) === undefined) return 'failed' as const;
              await recordTurnedAway('failed');
              throw fault;
            },
          ),
        );
      }
      const opened = openToken(keys, body.summaryToken, { investigationId: investigation.id, actorId: request.principalId, policyVersion, now: Date.now() });
      if (!opened.ok || opened.payload.wordListVersion !== NOTES_WORD_LIST_VERSION) return turnAway();
      const { payload } = opened;
      if (await withheldByPolicy(request, payload.mask)) return turnAway();
      const kept = payload.templates.flatMap((template, index) => (template.storable ? [{ template, index }] : []));
      const notCopied = payload.templates.length - kept.length;
      await storeCopyAttempt(options.durable, request, investigation);
      // the application records what its look before the write refuses, so the route adds no second event for it
      let lookRefused = false;
      const look = request.confirmBeforeKeeping;
      const beforeWrite = look === undefined ? undefined : (): Promise<void> => look().catch((error: unknown) => {
        lookRefused = true;
        throw error;
      });
      let answer: CopyToNotesResponse;
      try {
        if (kept.length === 0) {
          await aiNotes.canWrite(investigation.id);
          const held = await aiNotes.read(investigation.id);
          answer = { copied: 0, notCopied, alreadyCopied: false, version: held.version, save: held.save };
        } else {
          const refOf = (key: string) => payload.inputRefs.find((candidate) => candidate.key === key);
          const entry = {
            tokenId: payload.tokenId,
            generatedBy: payload.generatedBy,
            modelRef: payload.modelRef,
            promptId: payload.promptId,
            promptVersion: payload.promptVersion,
            generatedAt: new Date(payload.generatedAt).toISOString(),
            wordListVersion: payload.wordListVersion,
            label: LABEL,
            // without a sign-in there is no decision to keep, and the entry stays as an earlier release reads it
            ...(policyVersion === 'none' ? {} : { policyVersion }),
            sentences: kept.map(({ template, index }) => ({ text: template.text, placeholders: template.placeholders, cites: [...new Set(payload.sentences[index]?.cites ?? [])].flatMap((key) => refOf(key) ?? []) })),
            inputRefs: [...payload.inputRefs],
          };
          const stored = await aiNotes.append({ investigationId: investigation.id, expectedVersion: body.version, entry, maxRefs: request.caseSummarizer.maxElements, beforeWrite });
          answer = stored.outcome === 'already-stored' ? { copied: 0, notCopied: 0, alreadyCopied: true, version: stored.version, save: stored.save } : { copied: kept.length, notCopied, alreadyCopied: false, version: stored.version, save: stored.save };
        }
      } catch (error) {
        // a refusal of the capability for a lost right is `ACCESS_DENIED` here; a stale version and a list or entry over its bounds keep their own codes
        const code = codeOf(error);
        if (code === undefined || !LOST_RIGHT.has(code)) throw error;
        // what is not found is a grant lost under the copy, which the application has recorded, or an investigation that is gone, looked up by its owner: neither is written here
        if (code === 'NOT_FOUND' || lookRefused) throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
        return turnAway(readOnlySchema.safeParse(error).success ? 'refused' : 'denied');
      }
      // the notes are stored and the attempt is on the durable writer: the outcome event is queued by the application, which counts and logs a failure of it, and the copy is answered
      await request.audit
        .record({
          actorId: request.principalId,
          actorRole: role,
          action: COPY_CLOSING_ACTION,
          result: 'success',
          sourceId: investigation.sourceId,
          ...auditInvestigationOf(investigation.id),
          detail: { notes: { runId: payload.runId, copied: answer.copied, notCopied: answer.notCopied, alreadyCopied: answer.alreadyCopied } },
          traceId: request.traceId,
        })
        .catch(() => undefined);
      return answer;
    },
  };
}
