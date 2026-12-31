import { markAskRunner, markReadElements } from './ai-reads.js';
import { currentGate } from './current-gate.js';
import { unchangedPerson } from '../seams/work-person.js';
import { EXTENSION_STREAM_RESERVED_EVENTS, ExtensionRefusal, parseExtensionRefusal, type AnswerTags, type ExtensionRoute, type AskClassifier, type CaseSummarizer, type ExtensionRefusalFields, type AuditSink, type ExtensionLogger, type ExtensionRequest, type InvestigationResponse, type ProfileExtension, type RequestGate, type StoredElements } from '@neburyx/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppStore } from '../app-store.js';
import { z } from 'zod';
import { AppError, RequestCancelled, RulesRefusal, errorResponse, errorStatus } from '../errors.js';
import { holdDecision, underOneDecision } from '../gate/one-decision.js';
import { restrictionOf } from '../mapping/narrow.js';
import { replayDelivery, replayRefusal } from '../audit/delivery.js';
import type { ReleaseCheck, RequestRelease } from '../identity/release-check.js';
import { principalOf } from '../identity/request-principal.js';
import { IDEMPOTENT_REPLAY_HEADER, fingerprintOf, idempotencyKeyOf, runOnce, type ReplayedUnder } from '../exports/idempotency.js';
import { AI_ROUTE_CAPABILITY } from '../identity/ai-capability.js';
import { maskWasRaised, replayedBodyOf } from '../masking/floor.js';
import { hasRevealPermit, revealedSourceOf } from '../masking/reveal-permit.js';
import { communityAskClassifier, communityCaseSummarizer } from '../seams/community-seams.js';
import { masksByPolicy, type PolicyProvider, type Principal } from '../seams/seams.js';
import { confirmedStream, createStreamWriter, wantsStream } from './stream.js';
import { keepingDecisions, sourceDecisionOf, type DeclaredTypesOf } from '../identity/source-decision.js';
import { noteSourceOf } from '../identity/request-sources.js';
import { policyAnswer } from '../registry/readable-sources.js';
import { SOURCE_READ_AUDIT_ACTION } from '../graph/elements-reader.js';
import type { RouteCatalogs } from '../registry/route-catalogs.js';
import { createRequestSwitches, type RequestSwitches } from '../settings/request-switches.js';
import type { SwitchLook } from '../settings/switches.js';

/** What a download route hands over, whatever its own schema allows: bytes, a plain file name and a media type, so no header is made from anything else. */
const downloadFileSchema = z.strictObject({ bytes: z.instanceof(Uint8Array), filename: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/), mediaType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/) });

/** What an extension route gets as its abort signal when the application gave no way to tell that the client gave up. */
const NEVER_ABORTED = new AbortController();

/** What a route that declares itself idempotent is run with: the store of the keys, the policy of the source and its version, and whether the person may still read the source. */
interface ExtensionIdempotency {
  readonly store: Pick<AppStore, 'startIdempotent' | 'finishIdempotent' | 'forgetIdempotent'>;
  /** What the fingerprint of a request holds of its source (see `replayedSourceOf`). */
  readonly sourceIdentity: (sourceId: string) => string;
  readonly policy: PolicyProvider;
  readonly declaredTypesOf?: DeclaredTypesOf | undefined;
  readonly stillReadable: (sourceId: string) => Promise<boolean>;
  /** Where the event of a stored answer handed out again goes: the durable sink of reads. */
  readonly replayAudit: AuditSink;
  /** Where the event of a refused replay goes: the queue. */
  readonly refusalAudit: AuditSink;
  /** Whether everything the references name still comes back to a person a type is hidden from; rejects when the source gave no answer. Absent, no answer with references is replayed to them. */
  readonly stillShown?: (call: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string; readonly signal: AbortSignal }, under: ReplayedUnder, elements: StoredElements) => Promise<boolean>;
}

export interface ExtensionMount {
  readonly idempotency?: ExtensionIdempotency;
  readonly previewOn: boolean;
  /** What the console says of the AI features now; absent where no one can sign in, so nothing the console saved applies. */
  readonly switchLook?: SwitchLook | undefined;
  readonly audit: AuditSink;
  readonly askClassifier: AskClassifier;
  readonly caseSummarizer: CaseSummarizer;
  /** What a close does with the assistant's chats, for the routes that say it. */
  readonly threadRetention?: ExtensionRequest['threadRetention'];
  /** Signs a text (the Continue token); absent, a route that needs it refuses. */
  readonly signText?: ExtensionRequest['signText'];
  /** `ExtensionRequest.revealValues` of one request; absent, no route that asks may show a value. */
  readonly revealValuesFor?: (request: FastifyRequest) => ExtensionRequest['revealValues'];
  /** Counts the schema reads of a trace; absent, the extension counts none. */
  readonly schemaReadsFor?: ExtensionRequest['schemaReadsFor'];
  /** The person of a request as the store holds them now, for the work that outlives the request; absent, a person cannot change. */
  readonly currentPrincipal?: (principalId: string) => Promise<Principal | undefined>;
  /** Reads the elements of a view again for one request, bound to its caller, its trace ID and its abort signal; absent, a route that reads elements refuses. */
  readonly readCaptureFor?: (context: { readonly principal: Principal; readonly traceId: string; readonly signal: AbortSignal }) => ExtensionRequest['readCapture'];
  readonly readElementsFor?: (context: { readonly principal: Principal; readonly traceId: string; readonly signal: AbortSignal ; readonly auditAction?: string}) => ExtensionRequest['readElements'];
  /** Reads the elements of a source again for one request with no investigation (Ask's route), bound to its caller, its trace ID and its abort signal; absent, a route that reads them refuses. */
  readonly readSourceElementsFor?: (context: { readonly principal: Principal; readonly traceId: string; readonly signal: AbortSignal ; readonly auditAction?: string}) => ExtensionRequest['readSourceElements'];
  /** Whether the caller still has the investigation of a view and its source, for one request; absent, a route that asks it refuses. */
  readonly investigationReadableFor?: (context: { readonly principal: Principal; readonly traceId: string }) => ExtensionRequest['investigationReadable'];
  /** Whether stored copies of an investigation's source may still be served to the caller, for one request. */
  readonly checkStoredFor?: (context: { readonly principal: Principal; readonly traceId: string; readonly signal?: AbortSignal; readonly auditAction?: string }) => ExtensionRequest['checkStored'];
  /** The identity of the source of the caller's investigation as the application holds it now, after the checks of `investigationReadable`; absent, a route that compares it refuses. */
  readonly investigationIdentityFor?: (context: { readonly principal: Principal; readonly traceId: string }) => ExtensionRequest['investigationIdentity'];
  /** The entity the caller's investigation was opened on, from its record, for one request; absent, no anchor reaches a view. */
  readonly investigationAnchorFor?: (context: { readonly principal: Principal; readonly traceId: string }) => ExtensionRequest['investigationAnchor'];
  /** The signed cursor of the product for the caller, for one request. */
  readonly cursorsFor?: (context: { readonly principal: Principal }) => ExtensionRequest['cursors'];
  readonly listVersionFor?: (context: { readonly principal: Principal }) => ExtensionRequest['listVersion'];
  /** The labels of the caller's investigations among a set of ids, for one request. */
  readonly investigationLabelsFor?: (context: { readonly principal: Principal; readonly traceId: string }) => ExtensionRequest['investigationLabels'];
  /** The investigations of a set of ids that the caller's investigations list shows, as it shows them. */
  readonly chatInvestigationsFor?: (context: { readonly principal: Principal; readonly traceId: string }) => ExtensionRequest['chatInvestigations'];
  /** The source of the caller's investigation, from its record, for one request; rejects as `NOT_FOUND` for an investigation that is not the caller's; absent, a route that declares an `investigation` refuses. */
  readonly investigationSourceFor?: (context: { readonly principal: Principal; readonly traceId: string }) => ((investigationId: string) => Promise<string>) | undefined;
  /** The AI notes of the caller's own drafts, for one request; absent, a route that stores or reads them refuses. */
  readonly aiNotesFor?: (context: { readonly principal: Principal; readonly traceId: string }) => ExtensionRequest['aiNotes'];
  /** The runner of Ask for one request, bound to its caller, its trace ID and its abort signal; absent, a route that runs Ask refuses. */
  readonly askRunnerFor?: (context: { readonly principal: Principal; readonly traceId: string; readonly signal: AbortSignal; readonly confirmPerson?: () => Promise<void> }) => ExtensionRequest['askRunner'];
  /** Whether the caller may read a source, for one request; absent, a route that asks it refuses. */
  readonly askSourceReadableFor?: (context: { readonly principal: Principal; readonly traceId: string ; readonly auditAction?: string}) => ExtensionRequest['askSourceReadable'];
  /** The saved patterns the caller may run on a source, for one request; absent, no saved pattern is offered to Ask. */
  readonly askPatternsFor?: (context: { readonly principal: Principal; readonly traceId: string }) => ExtensionRequest['askPatterns'];
  /** One saved pattern by its id, for one request; absent, a run that names a pattern is refused. */
  readonly askPatternFindFor?: (context: { readonly principal: Principal; readonly traceId: string; readonly auditAction?: string }) => ExtensionRequest['askPatternFind'];
  /** The type names, roles, patterns and relationship ends the routes are handed, made from what the caller may see; absent, a route is handed none. */
  readonly catalogsFor?: (principal: Principal) => Promise<RouteCatalogs>;
  /** The read of what is hidden from a person as they are at each call, of the gate of work that outlives a request. */
  readonly hiddenTypesNowFor?: (principal: Principal) => NonNullable<ExtensionRequest['hiddenTypesNow']>;
  readonly sensitiveKeys?: ExtensionRequest['sensitiveKeys'];
  readonly sensitivityVersion?: ExtensionRequest['sensitivityVersion'];
  readonly mappingVersion?: ExtensionRequest['mappingVersion'];
  readonly sourceIdentity?: ExtensionRequest['sourceIdentity'];
  /** What an answer says of one source, from the decision made for the caller while the request was answered; absent, no answer says anything. */
  readonly answerTagsFor?: (principal: Principal, sourceId: string) => AnswerTags;
  /** The approved lists for one request, with the request's signal; absent, the extension has none. */
  readonly watchlistsFor?: (context: { readonly signal: AbortSignal }) => ExtensionRequest['watchlists'];
  /** Reads the person of a request again before anything of its answer leaves; absent, nothing is read again. */
  readonly release?: ReleaseCheck;
  /** The signal that is aborted when the client gives up the request. */
  readonly signalOf?: (request: FastifyRequest) => AbortSignal;
  /** Aborts the signal of a request, as a client that gives up does; used when a stream outlives its limit. */
  readonly abortOf?: (request: FastifyRequest, reason?: unknown) => void;
}

/**
 * The read of an investigation, which only a reader of it may make, with what the extension adds to it: whether it has a saved checked list its readers are shown, as a yes or a no and nothing of the list; left out when there is no
 * extension or it cannot tell, and, logged, when its store fails. The investigation is answered all the same.
 */
export async function withExtensionAnswer(extension: ProfileExtension | undefined, answer: InvestigationResponse, logger: ExtensionLogger): Promise<InvestigationResponse> {
  const has = await extension?.hasSavedCheckedList?.(answer.investigation.id).catch(() => {
    logger.warn({ event: 'saved-list.presence_failed' }, 'whether the investigation has a saved checked list could not be read; the investigation is answered without it');
    return undefined;
  });
  return has === undefined ? answer : { ...answer, savedCheckedList: has };
}

const namesSourceSchema = z.looseObject({ sourceId: z.string() });
const sourceRowsSchema = z.looseObject({ items: z.array(namesSourceSchema) });
const answerObjectSchema = z.looseObject({});

/** The reply with what is said of its source beside it, or of each row's source beside the row: see `ExtensionRoute.answerTags`. A reply of another shape is left to its schema to refuse. */
function withAnswerTags(reply: unknown, of: NonNullable<ExtensionRoute['answerTags']>, sourceId: string | undefined, tagsOf: (sourceId: string) => AnswerTags): unknown {
  if (of === 'items') {
    const listed = sourceRowsSchema.safeParse(reply);
    return listed.success ? { ...listed.data, items: listed.data.items.map((item) => ({ ...item, ...tagsOf(item.sourceId) })) } : reply;
  }
  const answer = answerObjectSchema.safeParse(reply);
  const named = of === 'answer' ? namesSourceSchema.safeParse(reply).data?.sourceId : sourceId;
  return answer.success && named !== undefined ? { ...answer.data, ...tagsOf(named) } : reply;
}

export function mountExtensionRoutes(app: FastifyInstance, extension: ProfileExtension, mount: ExtensionMount): void {
  for (const group of extension.routeGroups) {
    for (const route of group.routes) {
      if (route.stream !== undefined) {
        // a stream has no replay and no stored error body, and its last line and its failure line are the core's: a route that says otherwise does not start
        if (route.idempotent !== undefined) throw new Error(`the route ${route.method} ${route.url} declares both a stream and idempotency`);
        for (const reserved of EXTENSION_STREAM_RESERVED_EVENTS) if (Object.hasOwn(route.stream.events, reserved)) throw new Error(`the route ${route.method} ${route.url} declares the event ${reserved}, which the application owns`);
      }
      if (route.download === true) {
        // a file is sent once, after its answer is valid: it has no events, no stored copy to replay and no verb that takes a body
        if (route.stream !== undefined || route.idempotent !== undefined || route.method !== 'GET') throw new Error(`the route ${route.method} ${route.url} declares a download with a stream, idempotency or a method other than GET`);
      }
      if (route.bodyLimit !== undefined && !(Number.isSafeInteger(route.bodyLimit) && route.bodyLimit > 0)) throw new Error(`the route ${route.method} ${route.url} declares a body limit that is not a positive whole number`);
      // an extension loaded around the type check must not get a route that runs for nobody
      if (route.permission !== 'principal') throw new Error(`the route ${route.method} ${route.url} must declare the principal permission`);
      app.route({
        method: route.method,
        url: route.url,
        exposeHeadRoute: false,
        ...(route.bodyLimit === undefined ? {} : { bodyLimit: route.bodyLimit }),
        config: { permission: route.permission, ...(route.changesOnRead === true ? { changesOnRead: true as const } : {}), ...(route.capability === undefined ? {} : { capability: AI_ROUTE_CAPABILITY }) },
        handler: (request, replyOut) => keepingDecisions(async () => {
          const principal = principalOf(request);
          let body: unknown;
          const deployed = mount.previewOn && route.active?.() !== false;
          // looked at before anything of the request is read, and only for a route the deployment leaves on
          const switches = deployed && route.feature !== undefined && mount.switchLook !== undefined ? await createRequestSwitches(mount.switchLook, route.feature, mount.audit, { actorId: principal.id, actorRole: principal.role, traceId: request.id }) : undefined;
          const live = deployed && switches?.entry === undefined;
          // with the switch off, or the feature of the route off, the route group refuses before it reads the body, so a refusal is audited whatever the body is
          if (route.requestSchema !== undefined && live) {
            const parsedBody = route.requestSchema.safeParse(request.body);
            if (!parsedBody.success) throw new AppError('INVALID_REQUEST');
            body = parsedBody.data;
          }
          let params: unknown;
          let queryValues: unknown;
          let investigation: { readonly id: string; readonly sourceId: string } | undefined;
          if (live) {
            if (route.params !== undefined) {
              const parsedParams = route.params.safeParse(request.params);
              if (!parsedParams.success) throw new AppError('INVALID_REQUEST');
              params = parsedParams.data;
            }
            if (route.query !== undefined) {
              const parsedQuery = route.query.safeParse(request.query);
              if (!parsedQuery.success) throw new AppError('INVALID_REQUEST');
              queryValues = parsedQuery.data;
            }
            if (route.investigation !== undefined) {
              const named = params === undefined || typeof params !== 'object' || params === null ? undefined : Object.getOwnPropertyDescriptor(params, route.investigation.param)?.value;
              const sourceOf = mount.investigationSourceFor?.({ principal, traceId: request.id });
              if (typeof named !== 'string' || sourceOf === undefined) throw new AppError(sourceOf === undefined ? 'INTERNAL_ERROR' : 'INVALID_REQUEST');
              try {
                investigation = { id: named, sourceId: await sourceOf(named) };
              } catch (error) {
                if (error instanceof AppError && error.code === 'NOT_FOUND') throw new AppError(route.investigation.missing);
                throw error;
              }
              // what such a route gives or changes is of this source, whether or not it reads it
              if (mount.idempotency !== undefined) {
                const { policy, declaredTypesOf } = mount.idempotency;
                const { sourceId } = investigation;
                await policyAnswer(() => sourceDecisionOf(policy, { principal, sourceId }, declaredTypesOf));
              }
            }
          }
          const catalogs = await mount.catalogsFor?.(principal);
          // the route's action until the route says its end has an event of its own, and each read's own from then on
          let ownEnding = false;
          const refusedAs = () => (route.refusalAction === undefined || ownEnding ? {} : { auditAction: route.refusalAction });
          /** A member whose refusal is recorded under the action in force when it is called: built once for the route's, and again where that no longer holds. */
          const underTheAction = <Args extends unknown[], Result>(build: () => ((...args: Args) => Promise<Result>) | undefined): ((...args: Args) => Promise<Result>) | undefined => {
            const first = build();
            return first === undefined ? undefined : (...args) => ((ownEnding ? build() : undefined) ?? first)(...args);
          };
          /** The members that reach the gate or read the caller's records, bound to this caller and to a trace and a signal: the request's own, or those of work that outlives it (`gateFor`). */
          const gateOf = (principal: Principal, traceId: string, signal: AbortSignal | undefined, look?: () => Promise<void>): RequestGate => {
            const askSourceReadable = underTheAction(() => mount.askSourceReadableFor?.({ principal, traceId, ...refusedAs() }));
            const unmarkedElements = signal === undefined ? undefined : underTheAction(() => mount.readElementsFor?.({ principal, traceId, signal, ...refusedAs() }));
            const readElements = unmarkedElements === undefined ? undefined : markReadElements(unmarkedElements);
            const unmarkedSourceElements = signal === undefined ? undefined : underTheAction(() => mount.readSourceElementsFor?.({ principal, traceId, signal, ...refusedAs() }));
            const readSourceElements = unmarkedSourceElements === undefined ? undefined : markReadElements(unmarkedSourceElements);
            const investigationReadable = mount.investigationReadableFor?.({ principal, traceId });
            const checkStored = underTheAction(() => mount.checkStoredFor?.({ principal, traceId, ...(signal === undefined ? {} : { signal }), ...refusedAs() }));
            const investigationIdentity = mount.investigationIdentityFor?.({ principal, traceId });
            const investigationAnchor = mount.investigationAnchorFor?.({ principal, traceId });
            const askPatterns = mount.askPatternsFor?.({ principal, traceId });
            const askPatternFind = underTheAction(() => mount.askPatternFindFor?.({ principal, traceId, ...refusedAs() }));
            const unmarkedRunner = signal === undefined ? undefined : mount.askRunnerFor?.({ principal, traceId, signal, ...(look === undefined ? {} : { confirmPerson: look }) });
            const askRunner = unmarkedRunner === undefined ? undefined : markAskRunner(unmarkedRunner);
            return {
              ...(mount.idempotency === undefined ? {} : { policyVersion: sourceVersionFor(mount.idempotency, principal), sourceReadable: sourceReadableOf(mount.idempotency, principal), mayReveal: mayRevealOf(mount.idempotency, principal), sourceGranted: sourceGrantedOf(mount.idempotency, principal, route.refusalAction ?? SOURCE_READ_AUDIT_ACTION, () => request.log.warn({ event: 'identity.source_check_failed' }, 'whether the person may read the source could not be read; the request is not run')), policyMasks: policyMasksOf(mount.idempotency.policy, principal) }),
              ...(askSourceReadable === undefined ? {} : { askSourceReadable }),
              ...(askPatterns === undefined ? {} : { askPatterns }),
              ...(askPatternFind === undefined ? {} : { askPatternFind }),
              ...(askRunner === undefined ? {} : { askRunner }),
              ...(readElements === undefined ? {} : { readElements }),
              ...(readSourceElements === undefined ? {} : { readSourceElements }),
              ...(investigationReadable === undefined ? {} : { investigationReadable }),
              ...(checkStored === undefined ? {} : { checkStored }),
              ...(investigationIdentity === undefined ? {} : { investigationIdentity }),
              ...(investigationAnchor === undefined ? {} : { investigationAnchor }),
              ...(mount.hiddenTypesNowFor === undefined ? {} : { hiddenTypesNow: mount.hiddenTypesNowFor(principal) }),
            };
          };
          // one for the request, shared by every gate built for its work: access lost under one is lost under all of them
          const workPerson = mount.currentPrincipal === undefined ? undefined : unchangedPerson(principal, mount.currentPrincipal);
          const gateForWork = (traceId: string, signal: AbortSignal): RequestGate =>
            currentGate(gateOf(principal, traceId, signal), { person: workPerson ?? (() => Promise.resolve(principal)), gateOf: (person) => gateOf(person, traceId, signal) });
          // nothing of the answer, a part of a stream or a stored one included, leaves for access the person no longer has
          const personRelease = mount.release?.of(request);
          const release = personRelease === undefined ? undefined : (switches?.release(personRelease) ?? personRelease);
          if (route.refusalAction !== undefined) release?.actsAs(route.refusalAction);
          if (typeof request.body === 'object' && request.body !== null && 'summaryToken' in request.body) switches?.takesSummary();
          // a route that names the reason of lost access answers every change with it, and what a reveal shows is refused as access denied
          const answersDenied = (sourceId: string | undefined): void => release?.answersDenied(route.lostAccessReason, sourceId);
          const revealedSource = revealedSourceOf(principal);
          if (route.lostAccessReason !== undefined || revealedSource !== undefined) answersDenied(revealedSource);
          const askForValues = mount.revealValuesFor?.(request);
          const revealValues =
            askForValues === undefined
              ? undefined
              : async (sourceId: string): Promise<boolean> => {
                  const given = await askForValues(sourceId);
                  if (given) answersDenied(sourceId);
                  return given;
                };
          const build = (): ExtensionRequest => {
            const chatInvestigations = mount.chatInvestigationsFor?.({ principal, traceId: request.id });
            const cursors = mount.cursorsFor?.({ principal });
            const listVersion = mount.listVersionFor?.({ principal });
            const investigationLabels = mount.investigationLabelsFor?.({ principal, traceId: request.id });
            const watchlists = mount.watchlistsFor?.({ signal: mount.signalOf?.(request) ?? NEVER_ABORTED.signal });
            const aiNotes = mount.aiNotesFor?.({ principal, traceId: request.id });
            const gate = gateOf(principal, request.id, mount.signalOf?.(request), release?.applies() === true ? () => release.confirm() : undefined);
            const captureSignal = mount.signalOf?.(request);
            const readCapture = captureSignal === undefined ? undefined : mount.readCaptureFor?.({ principal, traceId: request.id, signal: captureSignal });
            return {
              principalId: principal.id,
              principalRole: principal.role,
              principalName: principal.displayName,
              previewOn: live,
              ...(mount.threadRetention === undefined ? {} : { threadRetention: mount.threadRetention }),
              ...(switches?.entry === undefined ? {} : { featureOff: switches.entry }),
              ...(switches?.summaryOff === true ? { summaryOff: true as const } : {}),
              traceId: request.id,
              ...(maskWasRaised(request) ? { maskRaised: true } : {}),
              ...(revealValues === undefined ? {} : { revealValues }),
              ...(release?.applies() === true ? personChecksOf(release) : {}),
              recordsItsEnding: () => {
                ownEnding = true;
                release?.actsAs(SOURCE_READ_AUDIT_ACTION);
              },
              audit: mount.audit,
              askClassifier: mount.askClassifier !== communityAskClassifier ? mount.askClassifier : (extension.askClassifier?.() ?? mount.askClassifier),
              caseSummarizer: summarizerFor(switches, mount.caseSummarizer !== communityCaseSummarizer ? mount.caseSummarizer : (extension.caseSummarizer?.() ?? mount.caseSummarizer)),
              signal: mount.signalOf?.(request) ?? NEVER_ABORTED.signal,
              ...(mount.signText === undefined ? {} : { signText: mount.signText }),
              ...gate,
              ...(readCapture === undefined ? {} : { readCapture }),
              ...(mount.sensitiveKeys === undefined ? {} : { sensitiveKeys: mount.sensitiveKeys }),
              ...(mount.sensitivityVersion === undefined ? {} : { sensitivityVersion: mount.sensitivityVersion }),
              ...(mount.mappingVersion === undefined ? {} : { mappingVersion: mount.mappingVersion }),
              ...(mount.sourceIdentity === undefined ? {} : { sourceIdentity: mount.sourceIdentity }),
              ...(watchlists === undefined ? {} : { watchlists }),
              ...catalogs,
              gateFor: ({ traceId, signal }) => gateForWork(traceId, signal),
              ...(mount.schemaReadsFor === undefined ? {} : { schemaReadsFor: mount.schemaReadsFor }),
              ...(chatInvestigations === undefined ? {} : { chatInvestigations }),
              ...(cursors === undefined ? {} : { cursors }),
              ...(listVersion === undefined ? {} : { listVersion }),
              ...(investigationLabels === undefined ? {} : { investigationLabels }),
              ...(aiNotes === undefined ? {} : { aiNotes }),
              setResponseHeader: (name, value) => {
                // only a sign-in route sets a cookie or sends the client elsewhere
                if (/^(set-cookie|location)$/i.test(name)) throw new Error('an extension route may not set this header');
                void replyOut.header(name, value);
              },
              ...(body === undefined ? {} : { body }),
              ...(params === undefined ? {} : { params }),
              ...(queryValues === undefined ? {} : { query: queryValues }),
              ...(investigation === undefined ? {} : { investigation }),
            };
          };
          const produce = async (emit?: (name: string, members: unknown) => void, delivered?: () => Promise<unknown>): Promise<unknown> => {
          let reply: unknown;
          try {
            const handle = () => route.handler(emit === undefined ? build() : streamedRequest(build(), emit, delivered));
            reply = await (route.oneDecision === true ? underOneDecision(handle) : handle());
            // nothing of the answer leaves for a feature that was switched off while it was made
            await switches?.stillOn();
          } catch (error) {
            // what the handler made of a switched-off feature is answered as the refusal it was
            const switched = switches?.refusal();
            if (switched !== undefined) throw switched;
            const refusal = parseExtensionRefusal(error);
            // the application's own tools throw its errors: they keep their code
            if (refusal === undefined && error instanceof AppError) throw error;
            if (refusal === undefined) {
              // a handler that stops because the client gave up is a cancel, which the request's own log line already says (`aborted`), not a failure
              if (mount.signalOf?.(request).aborted === true) throw new RequestCancelled();
              request.log.error({ event: 'extension.handler_failed', extension: extension.name }, 'an extension handler failed');
              throw new AppError('INTERNAL_ERROR');
            }
            if ('audited' in refusal && !refusal.audited) request.log.warn({ event: 'extension.audit_failed', extension: extension.name }, 'the audit event of a refusal could not be written');
            const details = detailsOfRefusal(refusal);
            // an unavailable source gives its reason as the tag of the error, which is where the answer reads it from
            if (refusal.code === 'SOURCE_UNAVAILABLE') throw new AppError(refusal.code, details, refusal.reason);
            throw new AppError(refusal.code, details);
          }
          const tagsFor = mount.answerTagsFor;
          if (route.answerTags !== undefined && tagsFor !== undefined) {
            const named = route.answerTags === 'body' ? namesSourceSchema.safeParse(body).data?.sourceId : investigation?.sourceId;
            reply = withAnswerTags(reply, route.answerTags, named, (sourceId) => tagsFor(principal, sourceId));
          }
          const parsed = route.responseSchema.safeParse(reply);
          if (!parsed.success) {
            request.log.error({ event: 'extension.reply_invalid', extension: extension.name }, 'an extension reply did not match its schema');
            throw new AppError('INTERNAL_ERROR');
          }
          if (route.successStatus !== undefined) replyOut.code(route.successStatus);
          if (route.download === true) {
            // the headers of the file are set only now that the answer is valid, so an error answer has none of them
            const checked = downloadFileSchema.safeParse(parsed.data);
            if (!checked.success) {
              request.log.error({ event: 'extension.reply_invalid', extension: extension.name }, 'an extension reply did not match its schema');
              throw new AppError('INTERNAL_ERROR');
            }
            // a client that went while the answer was made gets nothing
            if (mount.signalOf?.(request).aborted === true) throw new RequestCancelled();
            const file = checked.data;
            return replyOut.header('Content-Type', file.mediaType).header('Content-Disposition', `attachment; filename="${file.filename}"`).send(Buffer.from(file.bytes));
          }
          return parsed.data;
          };
          if (route.stream !== undefined && live && wantsStream(request.headers.accept)) {
            const writer = createStreamWriter(request, replyOut, route.stream, () => {
              request.log.error({ event: 'extension.event_invalid', extension: extension.name }, 'an extension event did not match its schema');
              // the client was told the turn failed: the turn stops, so nothing more is read or sent for it
              mount.abortOf?.(request);
            });
            const timer = setTimeout(() => {
              writer.fail('QUERY_TIMEOUT');
              release?.answered();
              mount.abortOf?.(request);
            }, route.stream.maxMs);
            // a stream is past the check of an answer, so each of its parts is checked as it is delivered
            const confirmed = release?.applies() === true ? confirmedStream(writer, () => release.confirm(), (refused) => mount.abortOf?.(request, extensionRefusalOf(refused))) : undefined;
            try {
              const answer = await produce(confirmed?.emit ?? writer.emit, confirmed?.flushed);
              await confirmed?.settled();
              writer.finish(answer);
              release?.answered();
            } catch (thrown) {
              // the parts already given go first; a refused delivery is the failure, whatever the stopped work then threw
              const error = (await confirmed?.flushed()) ?? thrown;
              // before the first line the failure is the HTTP response of any request; after it, the last line of the stream
              if (!writer.started()) throw error;
              writer.fail(error instanceof AppError ? error.code : 'INTERNAL_ERROR', error instanceof AppError ? error.details : undefined);
              release?.answered();
            } finally {
              clearTimeout(timer);
            }
            return replyOut;
          }
          const { idempotency } = mount;
          if (route.idempotent === undefined || idempotency === undefined || !live) return produce();
          const queryAt = request.url.indexOf('?');
          if (queryAt >= 0) throw new AppError('INVALID_REQUEST');
          const path = request.url;
          const query = '';
          const key = idempotencyKeyOf(request.headers['idempotency-key']);
          if (key === undefined) throw new AppError('INVALID_REQUEST');
          const sourceId = route.idempotent.sourceOf(body, investigation);
          const { recheck, restricted, retryable } = route.idempotent;
          // the answer the handler made, so a failure after it (the answer could not be stored) is told apart from a failure of the handler
          let made: { readonly value: unknown } | undefined;
          const answer = await runOnce(
            { store: idempotency.store, policy: idempotency.policy, declaredTypesOf: idempotency.declaredTypesOf },
            {
              principal,
              sourceId,
              key,
              fingerprint: fingerprintOf({ method: route.method, path: path ?? '', query, body: replayedBodyOf(request), source: idempotency.sourceIdentity(sourceId) }),
              traceId: request.id,
              sourceConfigured: () => idempotency.stillReadable(sourceId),
              lookRefused: () => release?.refused() === true,
              ...(release === undefined ? {} : { beforeKeeping: () => release.confirm(), beforeRelease: () => release.confirmForRelease(), inPlaceOf: (error: unknown) => release.refusedInPlaceOf(error) }),
              ...(route.idempotent.commits === true ? { commits: true } : {}),
              ...(recheck === undefined ? {} : { stillReadable: () => recheck(build()) }),
              ...(restricted === undefined
                ? {}
                : {
                    shownUnderRestriction: (stored: unknown, under: ReplayedUnder) =>
                      restricted === 'facts' ? Promise.resolve(true) : (idempotency.stillShown?.({ traceId: request.id, principal, sourceId, signal: mount.signalOf?.(request) ?? NEVER_ABORTED.signal }, under, restricted(body, stored)) ?? Promise.resolve(false)),
                  }),
              onReplay: async () => {
                await switches?.stillOn();
                await replayDelivery({ sink: idempotency.replayAudit, logger: request.log, route: route.url, traceId: request.id, principal, sourceId })();
              },
              onRefused: replayRefusal({ sink: idempotency.refusalAudit, logger: request.log, route: route.url, traceId: request.id, principal, sourceId }),
            },
            async () => {
              const value = await produce();
              made = { value };
              return { statusCode: route.successStatus ?? 200, body: value, replayed: false, forget: retryable?.(value) === true };
            },
            (error) => (error instanceof AppError && error.code !== 'RATE_LIMITED' ? { statusCode: errorStatus(error.code), body: errorResponse(error.code, request.id, error.details) } : undefined),
          ).catch(async (error: unknown) => {
            const { notKept } = route.idempotent ?? {};
            if (made !== undefined && notKept !== undefined) {
              await notKept(made.value, build()).catch(() => request.log.error({ event: 'extension.not_kept_failed', extension: extension.name }, 'the hook of an answer that was not kept failed'));
            }
            throw error;
          });
          if (answer.replayed) replyOut.header(IDEMPOTENT_REPLAY_HEADER, 'true');
          return replyOut.code(answer.statusCode).send(answer.body);
        }),
      });
    }
  }
}

const summarizerFor = (switches: RequestSwitches | undefined, base: CaseSummarizer): CaseSummarizer => switches?.summarizer(base) ?? base;

const policyMasksOf = (policy: PolicyProvider, principal: Principal) => async (): Promise<boolean> => !hasRevealPermit(principal) && masksByPolicy(policy, principal);

/** The decision for a member of a request whose "no" takes something from the person: a policy that could not answer has refused nothing, so it is a fault of the request. */
async function answeredDecisionOf(idempotency: ExtensionIdempotency, principal: Principal, sourceId: string) {
  const decision = await policyAnswer(() => sourceDecisionOf(idempotency.policy, { principal, sourceId }, idempotency.declaredTypesOf));
  if (!decision.allowed && decision.reason === 'policy-unavailable') throw new AppError('INTERNAL_ERROR');
  return decision;
}

/** Whether the person may read a source now, by the rule a replay is checked by: the source is configured and the policy allows it. */
function sourceReadableOf(idempotency: ExtensionIdempotency, principal: Principal): (sourceId: string) => Promise<boolean> {
  return async (sourceId) => {
    // asked first, so that a policy that fails is a fault for a source no longer configured too
    const decision = await answeredDecisionOf(idempotency, principal, sourceId);
    return decision.allowed && (await idempotency.stillReadable(sourceId));
  };
}

function mayRevealOf(idempotency: ExtensionIdempotency, principal: Principal): (sourceId: string) => Promise<boolean> {
  return async (sourceId) => {
    const decision = await answeredDecisionOf(idempotency, principal, sourceId);
    // a person nothing masks reads the values with no grant to reveal them
    return decision.allowed && (!decision.maskSensitive || decision.mayReveal === true);
  };
}

/** A source the request is let at by its grant alone is noted, so that a grant lost before the answer is answered as for any source lost. */
function sourceGrantedOf(idempotency: ExtensionIdempotency, principal: Principal, routeAction: string, unanswered: () => void): (sourceId: string, action?: string) => Promise<boolean> {
  return async (sourceId, action = routeAction) => {
    const decision = await answeredDecisionOf(idempotency, principal, sourceId).catch((error: unknown) => {
      unanswered();
      throw error;
    });
    if (decision.allowed) noteSourceOf(principal, sourceId, action);
    return decision.allowed;
  };
}

function sourceVersionFor(idempotency: ExtensionIdempotency, principal: Principal): (sourceId: string) => Promise<string> {
  return async (sourceId) => {
    const decision = await answeredDecisionOf(idempotency, principal, sourceId);
    if (!decision.allowed) throw new AppError('ACCESS_DENIED');
    // as the application's own source access: a signed-in person has no version of a source that is no longer configured, so nothing kept under one is current for them
    if (principal.grantsVersion !== undefined && !(await idempotency.stillReadable(sourceId))) throw new AppError('ACCESS_DENIED');
    // a route held to one decision is refused here too when only what is hidden changed, which the version alone does not say
    holdDecision(sourceId, { restriction: restrictionOf(decision), policyVersion: decision.policyVersion });
    return decision.policyVersion;
  };
}

/** A refusal of the look at the person as one of an extension's own, so that what a route records of it says which; anything else is as it was thrown. */
function extensionRefusalOf(error: unknown): unknown {
  if (!(error instanceof AppError)) return error;
  // the only other conflict a look answers is a route's own, which is no reason of an extension's refusal
  if (error.code === 'CONFLICT') return (error.details as { readonly reason?: unknown } | undefined)?.reason === 'read-access-changed' ? new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' }) : error;
  if (error.code === 'UNAUTHENTICATED') return new ExtensionRefusal({ code: 'UNAUTHENTICATED' });
  if (error.code === 'NOT_FOUND') return new ExtensionRefusal({ code: 'NOT_FOUND' });
  if (error.code === 'ACCESS_DENIED') return (error.details as { readonly reason?: unknown } | undefined)?.reason === 'ai-off' ? new ExtensionRefusal({ code: 'ACCESS_DENIED', reason: 'ai-off', audited: true }) : new ExtensionRefusal({ code: 'ACCESS_DENIED' });
  return error;
}

/** The members with which a route has the person of its request read again. */
function personChecksOf(release: RequestRelease): Pick<ExtensionRequest, 'confirmPerson' | 'confirmBeforeKeeping'> {
  const confirmPerson = async (): Promise<void> => {
    try {
      await release.confirm();
    } catch (error) {
      throw extensionRefusalOf(error);
    }
  };
  return {
    confirmPerson,
    confirmBeforeKeeping: (changedAs) => {
      if (changedAs !== undefined) release.answersChanged(changedAs);
      return confirmPerson();
    },
  };
}

/** The request of a streamed answer: nothing is kept before the parts given so far have had their look, and nothing at all once one of them was refused. */
function streamedRequest(request: ExtensionRequest, emit: (name: string, members: unknown) => void, delivered: (() => Promise<unknown>) | undefined): ExtensionRequest {
  const { confirmBeforeKeeping } = request;
  if (delivered === undefined || confirmBeforeKeeping === undefined) return { ...request, emit };
  return {
    ...request,
    emit,
    confirmBeforeKeeping: async (changedAs) => {
      const refused = await delivered();
      if (refused !== undefined) throw extensionRefusalOf(refused);
      await confirmBeforeKeeping(changedAs);
    },
  };
}

/** The details a refusal names: only the reason and the figures it holds, which `errorResponse` then cuts to what the error model allows for its code. */
export function detailsOfRefusal(refusal: ExtensionRefusalFields): Record<string, unknown> | undefined {
  const details: Record<string, unknown> = {};
  for (const key of ['reason', 'timeoutMs', 'retryAfterMs', 'maxPage', 'maxHops', 'pathResultsCap'] as const) if (key in refusal) details[key] = (refusal as Record<string, unknown>)[key];
  // a run's ID leaves only with the refusal of a second run of the same person, and that refusal always names it
  if (refusal.code === 'CONFLICT' && refusal.reason === 'run-in-progress') details['runId'] = refusal.runId;
  // a saved list's ID and time leave only with the refusal of a second save of the same run, which is the caller's own list
  if (refusal.code === 'CONFLICT' && refusal.reason === 'already-saved') Object.assign(details, { savedListId: refusal.savedListId, savedAt: refusal.savedAt });
  return Object.keys(details).length === 0 ? undefined : details;
}
