import { COMMUNITY_POLICY_VERSION, ExtensionRefusal, assistantThreadResponseSchema, copyToNotesParamsSchema, type AssistantThreadResponse, type AuditSink, type ExtensionLogger, type ExtensionRequest, type ExtensionRoute, sameAllowance, sourceVersionNow, withheldByPolicy, rethrowRulesFailure } from '@neburyx/contracts';
import { z } from 'zod';
import { recordLostAccess } from '../agent-run/lost-access.js';
import { canonicalText } from '../questions/canonical.js';
import { elementsOfTurn, storedElementsOf, holdsUnmaskedTurns, presentThread, questionsOnly, type TurnChecks } from './thread-present.js';
import { THREAD_READ_ACTION, requireThreadSource, storeThreadDelivery } from './thread-delivery.js';
import type { AssistantThreadRead, AssistantThreadStore } from './thread-store.js';

/** Whether the caller's mask is on for this read: `mask=true`; absent or `false` is off. */
const threadQuerySchema = z.strictObject({ mask: z.enum(['true', 'false']).optional() });

const THREAD_URL = '/v1/assistant/investigations/:id/thread';
const THREAD_READ_FAILED = 'assistant-thread.read-failed';

/** The request has been counted against the person's rate for what the turns hold: a rate used up after it leaves the lists unchecked, and anything else goes on. */
function unlessRateLimited(error: unknown): undefined {
  if (error instanceof Error && 'code' in error && error.code === 'RATE_LIMITED') return undefined;
  throw error;
}

/**
 * Asks the application which of the turns made under the access the person has now may still be drawn. Turns of other access are not drawn at all, so nothing is read for them; the source is asked about for every thread of a signed-in person, a removed
 * or re-pointed one serving no turn.
 */
export async function checkTurns(request: ExtensionRequest, scope: { readonly id: string; readonly sourceId: string }, read: AssistantThreadRead, sourceVersion: string | undefined, floored: boolean): Promise<TurnChecks | undefined> {
  // a version that cannot be told is asked about too: a removed source draws as unchecked, not as other access
  if (sourceVersion === COMMUNITY_POLICY_VERSION || read.turns.length === 0) return undefined;
  if (request.checkStored === undefined) throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
  const candidates = read.turns
    .filter((turn) => sameAllowance(turn.stored?.policyVersion, sourceVersion) && !(floored && turn.stored?.maskOn !== true))
    .map((turn) => ({ id: turn.id, holds: elementsOfTurn(turn), told: turn.stored?.answer !== undefined || turn.heldUnreadable === true }))
    .filter(({ holds, told }) => told || holds.entities.length + holds.relationships.length > 0);
  // what each answer's model was given is checked beside what the turn holds: a sentence may name an element it does not cite. Where nothing is hidden the application answers without reading either
  const given = read.turns.filter((turn) => candidates.some(({ id }) => id === turn.id)).flatMap((turn) => {
    const listed = turn.stored?.answer?.given ?? [];
    return listed.length === 0 ? [] : [{ id: turn.id, holds: storedElementsOf(listed) }];
  });
  const context = { investigationId: scope.id, sourceId: scope.sourceId, madeUnder: sourceVersion };
  const held = await request.checkStored(context, candidates.map((candidate) => candidate.holds));
  // a list that names nothing beside what its turn holds has had its check with the turn
  const holding = new Map(candidates.map(({ id, holds }) => [id, new Set([...holds.entities, ...holds.relationships].map(canonicalText))] as const));
  const beside = given.filter(({ id, holds }) => [...holds.entities, ...holds.relationships].some((ref) => holding.get(id)?.has(canonicalText(ref)) !== true));
  // asked apart, so that the lists, which may be long, take none of the time of the check of what the turns hold: a list not checked costs only the model's words
  const lists = held.restricted && !held.sourceChanged && beside.length > 0 ? await request.checkStored(context, beside.map((list) => list.holds)).catch(unlessRateLimited) : undefined;
  const { restricted } = held;
  const sourceChanged = held.sourceChanged || lists?.sourceChanged === true;
  const of = new Map(candidates.map(({ id }, at) => [id, held.copies[at] ?? 'unchecked'] as const));
  const listed = new Map(beside.map(({ id }, at) => [id, lists?.copies[at] ?? 'unchecked'] as const));
  const givenOf = new Map(given.map(({ id }) => [id, listed.get(id) ?? of.get(id) ?? 'unchecked'] as const));
  // a list the source could not be asked about leaves the whole turn unchecked, so that a later read can ask again
  for (const [id, result] of givenOf) if (result === 'unreachable' && of.get(id) === 'checked') of.set(id, 'unreachable');
  return { restricted, sourceChanged, of, givenOf };
}

export interface ThreadRouteOptions {
  readonly threads: () => AssistantThreadStore | undefined;
  /** How many of the most recent turns one read gives. */
  readonly limit: () => number;
  readonly logger: () => ExtensionLogger | undefined;
  /** The application's durable writer as it is at the moment of the call; the read is stored on it before the thread is released, and with none attached the thread is refused. */
  readonly durable: () => AuditSink | undefined;
}

/**
 * The caller's own thread of one of their investigations: what kind of turn each was and how it ended, never a hash, a reference, a token or a run id. The investigation is the caller's or the answer is `NOT_FOUND`
 * before the handler runs, so is one on a source they may no longer read, and the thread is found by the caller's own id, so another person's thread is never read. A store that cannot read ends in the application's fixed `INTERNAL_ERROR`, and the log holds the investigation's id only.
 */
export function createAssistantThreadRoute(options: ThreadRouteOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: THREAD_URL,
    permission: 'principal',
    capability: 'ai',
    params: copyToNotesParamsSchema,
    query: threadQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: assistantThreadResponseSchema,
    answerTags: 'investigation',
    async handler(request: ExtensionRequest): Promise<AssistantThreadResponse> {
      const { investigation } = request;
      const store = options.threads();
      if (investigation === undefined || store === undefined) throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
      await requireThreadSource(request, THREAD_READ_ACTION, investigation);
      const maskNow = (request.query as z.infer<typeof threadQuerySchema> | undefined)?.mask === 'true';
      const failed = (error?: unknown): never => {
        rethrowRulesFailure(error);
        try {
          options.logger()?.warn({ event: THREAD_READ_FAILED, investigationId: investigation.id }, 'the thread of an investigation could not be read');
        } catch {
          // a logger that fails changes nothing
        }
        // an error that is not a refusal of the product is answered by the application as the fixed `INTERNAL_ERROR`, with no text of it
        throw new Error('the thread of an investigation could not be read');
      };
      const read = await store.read(investigation.id, request.principalId, options.limit()).catch(failed);
      const floored = await withheldByPolicy(request, false).catch(failed);
      const sourceVersion = await sourceVersionNow(request, investigation.sourceId);
      // outside the catch above: a refusal of the grant, of changed access, of the rate or of the audit answers as itself
      const checks = await checkTurns(request, investigation, read, sourceVersion, floored);
      let presented: AssistantThreadResponse;
      let heldBack = false;
      try {
        let version: string | undefined;
        try {
          version = request.sensitivityVersion?.(investigation.sourceId);
        } catch {
          version = undefined;
        }
        heldBack = floored && holdsUnmaskedTurns(read);
        presented = presentThread(read, maskNow, version, floored, sourceVersion, checks);
      } catch {
        return failed();
      }
      // of a source that can no longer be read, one taken out of the file among them, only what the person typed is sent: an answer holds counts and references beside its text
      // asked outside the catch above, so that a refusal by the rules of the source is told as itself
      if (sourceVersion === undefined && (await request.sourceReadable?.(investigation.sourceId)) === false) presented = questionsOnly(presented);
      if (heldBack) await recordLostAccess(request, investigation.sourceId, { action: THREAD_READ_ACTION, investigationId: investigation.id }, { madeMasked: false, stillShown: true });
      await storeThreadDelivery(options.durable, request, THREAD_READ_ACTION, investigation);
      const retention = await request.threadRetention?.();
      return retention === undefined ? presented : { ...presented, retention };
    },
  };
}
