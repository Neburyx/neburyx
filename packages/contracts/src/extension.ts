import type { ThreadRetention } from './thread-retention.js';
import type { ReadRetention } from './audit-retention.js';
import type { Socket } from 'node:net';
import { z, type ZodType } from 'zod';
import type { AdminLimitKey } from './admin-limits.js';
import type { AuditTransaction } from './audit.js';
import type { AiConnectionOutcome, AiDataFacts } from './admin-ai-data.js';
import type { AiFeature } from './admin-settings.js';
import type { AiSettings, AiStatusResponse } from './ai.js';
import type { AskFolder } from './ask-folder.js';
import type { ReadRefsRequest } from './read-refs.js';
import type { EdgeRef, ElementRef, GraphNode } from './graph.js';
import type { AiNotesCapability } from './ai-notes.js';
import type { WatchlistsCapability } from './watchlists.js';
import type { ChatInvestigation } from './investigations.js';
import type { CaseSummarizer, SummaryReading } from './summary.js';
import type { ASK_TEMPLATE_IDS, PACK_PATTERN_TEMPLATE_ID, SAVED_PATTERN_TEMPLATE_ID, AskPatternListing, AskPatternOffer, AskClassifier, AskNarrowedSearchInput, AskNarrowedSearchResult, AskSearchableType, AskResumeInput, AskResumeResult, AskRunResult } from './ask.js';
import { errorDetailsSchema, EVIDENCE_UNAVAILABLE_REASONS, RATE_LIMITED_REASONS, SOURCE_UNAVAILABLE_REASONS, type AccessDeniedReason } from './error-codes.js';
import type { AuditEvent, AuditSink } from './audit.js';
import type { IdentityMode, SignInSettings } from './sign-in.js';
import type { LinkSettings } from './links.js';
import type { EvidencePackStore } from './evidence-store.js';
import type { CapturedView } from './evidence-capture.js';
import type { PresetTemplate } from './mapping.js';
import type { PatternDefinition } from './pattern.js';
import type { MeResponse } from './me.js';
import type { PolicyContext, PolicyProvider, ResolvedPrincipal } from './policy.js';
import type { AdminTeam, AdminTeamMember } from './admin-teams.js';

/** What a list route binds a cursor to; a request that differs in any member cannot use the cursor. `source` is null for a list that is not scoped to one source. */
export interface ExtensionCursorBinding {
  readonly source: string | null;
  readonly sort: string;
  readonly filterHash: string;
  readonly target: string;
  /** The version of the person's access the list is read under: `policyVersion` of its source, or `listVersion` of a list that spans sources. */
  readonly version: string;
}

/** The product's signed cursor for the caller of this request: bound to the person and the binding, its version among them; it expires. */
export interface ExtensionCursors {
  mint(binding: ExtensionCursorBinding, position: Readonly<Record<string, string | number | boolean | null>>): string;
  /** The position of a cursor this request's binding allows; any other cursor rejects with `CURSOR_INVALIDATED`. */
  verify(cursor: unknown, binding: ExtensionCursorBinding): Readonly<Record<string, string | number | boolean | null>>;
}

/** The most investigations one call of `investigationLabels` names. */
export const INVESTIGATION_LABEL_IDS_MAX = 100;

/** What a list of records says about the investigation each belongs to. */
export interface InvestigationLabel {
  readonly id: string;
  readonly title: string;
  readonly caseRef: string | null;
  readonly sourceId: string;
}

export type ExtensionRoutePermission = 'principal';

export interface PrincipalRequest {
  readonly method: string;
  readonly cookie: string | undefined;
  readonly origin: string | undefined;
  /** Absent when it cannot be told, as behind a proxy that passed on an address that is none. */
  readonly clientAddress?: string;
}

export interface PrincipalResolver {
  readonly resolve: (request: PrincipalRequest) => Promise<ResolvedPrincipal | undefined>;
  /** Whether the request carries a credential this resolver reads, of any value, good or not. Absent, every request counts as carrying one. */
  readonly carriesCredential?: (request: Pick<PrincipalRequest, 'cookie'>) => boolean;
  /** The person with this ID as the store holds them now, with their role and grants; undefined when nobody of this ID may act, and it rejects when that cannot be read. For work that outlives the request that started it; absent, the person cannot change. */
  readonly current?: (principalId: string) => Promise<ResolvedPrincipal | undefined>;
  /** The person of a request already let in, read again from what it arrived with: undefined once its session or account has ended, and it rejects when that cannot be read. Writes nothing. Absent, the person of a request cannot change. */
  readonly again?: (request: PrincipalRequest) => Promise<ResolvedPrincipal | undefined>;
}

/** What a request shows of where it comes from, for the check that runs before anyone is resolved. A header sent twice arrives as one joined text, or as a list, and neither matches anything. */
export interface CheckedRequest {
  readonly method: string;
  readonly cookie: string | undefined;
  readonly origin: string | readonly string[] | undefined;
  /** `Sec-Fetch-Site`. */
  readonly fetchSite: string | readonly string[] | undefined;
  /** `x-neburyx-proof`. */
  readonly proof: string | readonly string[] | undefined;
  readonly host: string | undefined;
  /** Whether the connection may carry a session cookie, as the application judged it from the connection and its settings. */
  readonly secure: boolean;
}

/** The sign-in code's part in every request: the proofs a request must carry, and the life of its session. It resolves nobody. */
export interface RequestGuard {
  /** Whether the request may go on: `session` for a route of a person, `preSession` for a sign-in request made before there is one. `changes` marks a route that changes something under a safe method. */
  readonly allows: (request: CheckedRequest, kind: 'session' | 'preSession', changes: boolean) => boolean;
  /** Whether a navigation, which carries no proof, came from this origin; for the one route that opens in a tab. */
  readonly allowsNavigation: (request: CheckedRequest) => boolean;
  /** Renews the session of a request that passed every check, when it shows the application at work. */
  readonly accepted: (request: CheckedRequest) => Promise<void>;
  /** The proof of the session the request carries, or undefined when it carries none. */
  readonly sessionProof: (cookie: string | undefined) => string | undefined;
  /** What a browser with no session needs before it signs in: the proof, and the cookie unless it already holds a valid one. */
  readonly preSession: (cookie: string | undefined) => { readonly cookie: SignInCookie | undefined; readonly proof: string };
}

/** A sign-in route may be open to anyone: it is how a person gets to be known. */
export type SignInRoutePermission = 'public' | 'principal';

export interface SignInRequest {
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** The query string and the body as the route's schemas read them; absent for a route that declares no schema for one. */
  readonly query?: unknown;
  readonly body?: unknown;
  /** The address of the person's machine, as the resolver is told it: absent when it cannot be told. */
  readonly clientAddress?: string;
  readonly traceId: string;
  /** Aborted when the caller has gone before the answer; absent where a test builds a request without it. */
  readonly signal?: AbortSignal;
  /** The person of the request, on a `principal` route only. */
  readonly principal?: MeResponse['principal'];
}

export interface SignInCookie {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  /** How long the cookie is kept, in seconds; absent, it lasts as long as the browser session, and 0 removes it. */
  readonly maxAgeSeconds?: number;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  /** `none` is only accepted on a `secure` cookie. */
  readonly sameSite: 'strict' | 'lax' | 'none';
}

/**
 * What a sign-in handler answers. The application checks the whole of it before it sends any of it. A redirect is an `http` or `https` URL or a path of this origin, carries no body and has the status 302 or 303 (303 when none is given);
 * any other answer has the status 200, 201, 202 or 204.
 */
export interface SignInAnswer {
  readonly status?: number;
  readonly body?: unknown;
  readonly cookies?: readonly SignInCookie[];
  readonly redirect?: string;
}

export interface SignInRoute {
  readonly method: 'GET' | 'POST';
  /** A fixed path under `/v1/auth/`, or `/v1/me/password` for a `POST` by a person with a session. */
  readonly url: string;
  readonly permission: SignInRoutePermission;
  /** A person with no role may call the route. */
  readonly withoutRole?: true;
  /** The schema of the query string; a repeated parameter arrives as an array. It is the route's to choose: one that accepts any parameters lets the handler answer a malformed link itself, as the return from an identity provider needs. */
  readonly query?: ZodType;
  /** The largest body the route reads, in bytes; absent, the application's own limit. */
  readonly bodyLimit?: number;
  /** Required for a `POST` route and refused on a `GET` route: the strict schema of the body. */
  readonly requestSchema?: ZodType;
  /** The strict schema of the body of an answer; a route that declares none answers with no body. */
  readonly responseSchema?: ZodType;
  /** Runs before the body is read or checked, so a caller it turns away learns nothing else; throws an `ExtensionRefusal`. */
  readonly refuseFirst?: (request: Pick<SignInRequest, 'clientAddress' | 'traceId'>) => Promise<void>;
  readonly handler: (request: SignInRequest) => Promise<SignInAnswer>;
}

export interface ExtensionRequest {
  readonly principalId: string;
  readonly principalRole: Exclude<AuditEvent['actorRole'], 'system'>;
  /** The caller's display name, as the application shows it to the caller. Absent where a test builds a request without it. */
  readonly principalName?: string;
  /** Whether the preview switch is on for this process, as decided at start-up; a route group that is not on refuses its calls. */
  readonly previewOn: boolean;
  /** Set where the console's switch refuses the route though the deployment leaves it on, with why; `previewOn` is then false. */
  readonly featureOff?: 'ai-off' | 'settings-unavailable';
  /** Set where the console has the AI case summary off, so no drafted summary is taken or made. */
  readonly summaryOff?: true;
  /** What a close does with the assistant's chats now, or `undefined` while that cannot be read. */
  readonly threadRetention?: () => Promise<ThreadRetention | undefined>;
  readonly traceId: string;
  /** The application's queued audit member: recording returns at once and does not report a failed write, which the application counts and logs. */
  readonly audit: AuditSink;
  /** The body of a `POST` route, already parsed by the route's request schema. */
  readonly body?: unknown;
  /** The path parameters of the route, already parsed by its `params` schema. */
  readonly params?: unknown;
  /** The query of the route, already parsed by its `query` schema. */
  readonly query?: unknown;
  /** For a route that declares an `investigation`: the caller's investigation the path names and its source, read from the record and never from the body or the query. */
  readonly investigation?: { readonly id: string; readonly sourceId: string };
  /** The application's `AskClassifier`: the Community default unless the application was given another. */
  readonly askClassifier: AskClassifier;
  /** The application's `CaseSummarizer`: the Community default unless the application was given another. */
  readonly caseSummarizer: CaseSummarizer;
  /** The caller's policy version for a source, from the decision for that person and source; it rejects with `ACCESS_DENIED` when the person has no such decision, and with `INTERNAL_ERROR` when the policy throws, as `sourceReadable`, `sourceGranted` and `mayReveal` do. Absent, a route that binds a record to it refuses. */
  readonly policyVersion?: (sourceId: string) => Promise<string>;
  /** The version of the mapping of a source as the application holds it now (its configuration hash); absent, no version is readable. */
  readonly mappingVersion?: (sourceId: string) => string;
  /** Which source an id names as the application holds it now (its address and database), so that nothing made for a source since removed or re-pointed is used; a removed source has none, an empty text. Absent, a route that binds a record to it refuses. */
  readonly sourceIdentity?: (sourceId: string) => string;
  /** Whether the policy masks the `pii` properties of what the caller reads, so that a record made without the mask is not served; absent, a route that serves a stored record refuses. */
  readonly policyMasks?: () => Promise<boolean>;
  /** True when the masking floor turned on the mask of a body that had not asked for it: what the client sent beside it was made without the mask. */
  readonly maskRaised?: boolean;
  /**
   * For a route that learns its source only from the record it serves: whether this request, which says `mask=false`, may have values there.
   * A yes is given once the event of the reveal is stored, and the call rejects when it cannot be. Absent, no.
   */
  readonly revealValues?: (sourceId: string) => Promise<boolean>;
  /**
   * Reads the person of the request once more before anything is sent for them, a model call among it: rejects when their session or account has ended, when their role or grants are no longer those the request began with, or
   * when they cannot be read. Call it as the last thing awaited before the send. Absent where no person can be read again.
   */
  readonly confirmPerson?: () => Promise<void>;
  /**
   * Says that the request has begun something whose end it records in one event of its own. From then on a source found refused to the person is recorded under the action of the read that was refused and
   * not under the route's, so that the route's action says only how it ended. Absent, the application records no refusal under a route's action.
   */
  readonly recordsItsEnding?: () => void;
  /**
   * The same look, right before something is stored: inside the transaction, after its locks, where the write waits on one, so that a refusal keeps nothing. The answer is still checked before it is released. `changedAs` is
   * the reason a changed access answers with, for this look and the ones after it.
   */
  readonly confirmBeforeKeeping?: (changedAs?: 'pack-binding-changed') => Promise<void>;
  /** Aborted when the client gives up the request. */
  readonly signal: AbortSignal;
  /** Sends an event to the client of a streamed request: the name of one of the route's `stream.events` and its members, checked against that event's schema. Absent unless the route declares a stream and the client asked for one. Nothing sent here is logged. */
  readonly emit?: (name: string, members: unknown) => void;
  /** Sets a header of the response, before the first byte of the answer or of a stream is sent; a header set after that is not sent, and `Set-Cookie` and `Location` are refused. Absent where the route does not take part in a response (a test). */
  readonly setResponseHeader?: (name: string, value: string) => void;
  /** Signs a text: 64 lowercase hex characters, with a key that stays in the application. Absent, a route that needs it refuses. */
  readonly signText?: (canonical: string) => string;
  /**
   * The run of an intent of the caller on one source, through the gate: the factory is built for this request (its caller, trace ID and abort signal). The runner it returns reads only the source of the
   * scope, and its reads refuse, as `NOT_FOUND` and before anything is read, a source that is not configured or that the caller may not read; that refusal comes with the run, so a run that meets it is a failed run.
   */
  readonly askRunner?: (scope: AskRunScope) => AskRunner;
  /** Resolves when the caller may read the source and rejects with the `NOT_FOUND` refusal when the source is not configured or not the caller's; asked before anything is signed or sent. */
  readonly askSourceReadable?: (sourceId: string) => Promise<void>;
  /** Whether the caller may read the source now: it is configured and the policy allows it, the rule a replay of a stored answer is checked by. Reads no source and records nothing. */
  readonly sourceReadable?: (sourceId: string) => Promise<boolean>;
  /** Whether the policy lets the caller read the source without the mask now: nothing masks them, or they may turn the mask off. Asks for no values and records nothing. */
  readonly mayReveal?: (sourceId: string) => Promise<boolean>;
  /** Whether the caller holds the grant of the source now, whether or not it is still configured: for what was stored about a source that has been removed. Reads no source and records nothing. A grant that is lost before the answer is recorded under `action`, else under the action of the route. */
  readonly sourceGranted?: (sourceId: string, action?: string) => Promise<boolean>;
  /**
   * The elements of a view read again through the gate, for the caller and this request: the investigation must be the caller's and for the source, or the read is `NOT_FOUND`, as is a source the caller may not read. The references are
   * read through the reader the exports use, with the mask of the request: what the person may not export is left out, and the answer says how many references did not resolve, whether anything was left out and how many relationships are not yet retrieved.
   */
  readonly readElements?: (scope: ElementsScope, refs: ElementRefs) => Promise<SummaryReading>;
  /**
   * Elements of a source read again through the gate, for the caller and this request, with no investigation: the same reader as `readElements` (the mask of the request, what the person may not export left out and said
   * so, the references that did not resolve counted), for a route that has no investigation, such as Ask's. A source that is not configured or that the caller may not read is `NOT_FOUND`; at most `MAX_READ_REFS` references of
   * a kind in one call, more is refused.
   */
  /**
   * The elements of a view of an investigation read again through the gate for a capture: the reader the exports use, with its three limits and its refusals (`pack-too-large` before any read, `export-view-changed` when an item no longer resolves or the person may not export it), the reads it made and where they ran. The investigation must be the caller's and for the source, as for `readElements`.
   */
  readonly readCapture?: (scope: ElementsScope, refs: ElementRefs) => Promise<CapturedView>;
  readonly readSourceElements?: (scope: SourceElementsScope, refs: ElementRefs) => Promise<SummaryReading>;
  /** The AI notes of the caller's own drafts; absent, a route that stores or reads them refuses. */
  readonly aiNotes?: AiNotesCapability;
  /** The signed cursor of the product for this caller; absent, a route that pages refuses. */
  readonly cursors?: ExtensionCursors;
  /** What the cursors of a list over several sources are bound to: a change of the person's access to any source is a different value. */
  readonly listVersion?: () => Promise<string>;
  /** The title, REF and source of the investigations among `ids` (at most `INVESTIGATION_LABEL_IDS_MAX`) that are the caller's, not deleted, of any status, whose source the caller may read and is as the investigation left it; nothing for any other id. */
  readonly investigationLabels?: (ids: readonly string[]) => Promise<readonly InvestigationLabel[]>;
  /** Names, for the investigation ids asked about (at most `CHAT_INVESTIGATION_IDS_MAX`), the ones the caller's investigations list would show: open, not deleted, the caller's own, on a source the caller may read, each as that list shows it. Any other id is left out and nothing says why. More ids than the maximum is a programming error and rejects. Reads no source. */
  readonly chatInvestigations?: (ids: readonly string[]) => Promise<readonly ChatInvestigation[]>;
  /**
   * Whether copies kept of the caller's investigation may still be served, one answer for each, in order. `sourceChanged`: the source was removed or re-pointed, so nothing made from it is served. `restricted`: the caller's access to the source
   * hides a type; then each copy's elements were read again through the gate, as one request. `madeUnder` is the caller's version the copies were judged to be of; a decision that allows other things by the time of the reads rejects with `CONFLICT`
   * `read-access-changed`. With no sign-in nothing is read. With `rejectUnfinished`, a check the source gave no answer to, or that ran out of time, rejects with that read's own error instead of answering its copies
   * `unreachable` or `unchecked`, so that a copy that could not be checked is told from one that holds something no longer seen. With `readNodes`, the answer of a restricted access also carries the
   * entities that read gave back, masked as asked, so that a caller that needs their values reads them in no further request. With `oneRecord`, the copies are the parts of one record that holds at most
   * `mostCopies` of them: each copy keeps the limits of a copy and the record has none of them as a whole, and more copies than that reject with `CONFLICT` `record-no-longer-valid` with nothing read.
   */
  readonly checkStored?: (scope: { readonly investigationId: string; readonly sourceId: string; readonly madeUnder: string | undefined; readonly rejectUnfinished?: boolean; readonly readNodes?: { readonly mask: boolean }; readonly oneRecord?: { readonly mostCopies: number } }, copies: readonly StoredElements[]) => Promise<StoredCheck>;
  /** Resolves when the investigation is the caller's and is for the source, and the source is as the investigation left it; rejects with `NOT_FOUND`, or the source-changed refusal, otherwise. */
  readonly investigationReadable?: (investigationId: string, sourceId: string) => Promise<void>;
  /** Resolves the identity of the source of the caller's investigation as the application holds it now, after the checks of `investigationReadable` (and rejecting as it does); what an evidence pack recorded is compared with. Absent, a route that compares it refuses. */
  readonly investigationIdentity?: (investigationId: string, sourceId: string) => Promise<string>;
  /** The entity the investigation was opened on, as the person's own investigation record holds it and as a view refers to it, or undefined when the investigation has none or is of another source than the one named; rejects as the investigation's own read does (`NOT_FOUND` for one that is not the caller's). A hint for a view, never a source read. */
  readonly investigationAnchor?: (investigationId: string, sourceId: string) => Promise<ElementRefs['entities'][number] | undefined>;
  /** The caller's own saved patterns on a source (never the shared ones of other people), available against the mapping, newest changed first, at most as many as a catalog holds; `NOT_FOUND` for a source the caller may not read. */
  readonly askPatterns?: (sourceId: string) => Promise<AskPatternListing>;
  /** One of the caller's own saved patterns on a source, found by its id whatever the size of the listing: the same offer `askPatterns` would give, or undefined when it is not one the caller owns and may run now. */
  readonly askPatternFind?: (sourceId: string, id: string) => Promise<AskPatternOffer | undefined>;
  /** The plain-text descriptions the mapping gives the types of a source, read from the live mapping; mapping text only, never data. Absent, no description reaches a model. */
  readonly typeDescriptions?: (sourceId: string) => TypeDescriptions;
  /**
   * The property keys the mapping marks as personal data (`pii`) for each entity type of a source, which is exactly what the mask switch hides; a type with none is absent, a relationship has none; the title is the key `SENSITIVE_TITLE_KEY`
   * for a type whose title is built from such a property. Keys only, never a value; read from the live mapping. Absent, nothing can be classified as free of sensitive values.
   */
  readonly sensitiveKeys?: (sourceId: string) => ReadonlyMap<string, readonly string[]>;
  /** A fingerprint of those keys for every type of the source's mapping: it changes when any of them changes. */
  readonly sensitivityVersion?: (sourceId: string) => string;
  /**
   * The properties of each entity type of a source that carry a name and those that carry an identifier (with the kind a list uses for it), as the live mapping declares them for screening; a type with no declaration is absent.
   * Keys and kinds only, never a value. Absent, nothing can be screened.
   */
  readonly screeningRoles?: (sourceId: string) => ReadonlyMap<string, ScreeningRoles>;
  /** The operator's approved lists, for screening; the matching runs in the application and its signal is the request's. Absent, nothing can be screened. */
  readonly watchlists?: WatchlistsCapability;
  /** The analysis roles the mapping declares for a source, read from the live mapping: names of types and properties only, never a value. Empty lists when the mapping declares none; absent, only the analyses that need no role are offered (the two that read the projection's shape), and the two that need roles are not. */
  readonly analysisRoles?: (sourceId: string) => AnalysisRoles;
  /** The patterns the source's pack defines, in the pack's own order, with the version of that ordered list: read from the live mapping, no query text and no value. Absent, a source has no pattern for the plan. */
  readonly packPatterns?: (sourceId: string) => PackPatternList;
  /** The entity types each relationship type of a source joins, as the mapping declares them: names only. Absent, nothing says which types a relationship joins, and a read that needs it is not made. */
  readonly relationshipEnds?: (sourceId: string) => readonly RelationshipEnds[];
  /**
   * What of a source is hidden from the caller, or undefined when nothing is. A route offers nothing that names a hidden type, and no text of the operator's that names one is sent to a model for this caller. When the application cannot
   * tell what the caller may see, every type of the source is hidden. Never sent to a model. Absent, nothing is hidden.
   */
  readonly hiddenTypes?: (sourceId: string) => HiddenTypes | undefined;
  /** `hiddenTypes` read anew, for work that outlives its request: the one above says what was hidden as the request began. Rejects when the policy cannot be asked. */
  readonly hiddenTypesNow?: (sourceId: string) => Promise<HiddenTypes | undefined>;
  /**
   * The members of this request that reach the gate, built again for the same caller with another trace ID and abort signal: for work that outlives the request, such as an agent run, whose reads carry the run's trace and stop on the run's
   * signal, never the request's. Each of them reads the person's role and grants anew when it is called, and refuses when they cannot be read. Absent, such work cannot read.
   */
  readonly gateFor?: (context: { readonly traceId: string; readonly signal: AbortSignal }) => RequestGate;
  /** Counts the reads of a source's schema the gate makes in a trace, from now until the count is released. Absent, nothing is counted. */
  readonly schemaReadsFor?: (traceId: string) => SchemaReadCount;
}

/** The types of a source that are hidden from a person, by name, and every word the mapping calls them or their properties by: types, labels, display names and the names and labels of properties no shown type has. */
export interface HiddenTypes {
  readonly entityTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
  readonly names: readonly string[];
  /** What the person's view declares, the derived rules by id: what names something outside it, hidden or declared nowhere, is not offered. */
  readonly shown: { readonly entityTypes: readonly string[]; readonly relationshipTypes: readonly string[]; readonly derivedRules: readonly string[] };
}

/** The schema reads of one trace since it was counted: `undefined` when the application could not count them, never a low number; released when the work that asked is done. */
export interface SchemaReadCount {
  count(): number | undefined;
  release(): void;
}

/** The elements one kept copy holds, as the API returned them when it was made. */
export interface StoredElements {
  readonly entities: readonly ElementRef[];
  readonly relationships: readonly EdgeRef[];
}

/** `unchecked`: an element no longer comes back, or the copy is over the limits, of another source or could not be read in time; `unreachable`: the source could not be asked, so a later read may answer. */
export type StoredCheckResult = 'checked' | 'unchecked' | 'unreachable';

export interface StoredCheck {
  readonly restricted: boolean;
  readonly sourceChanged: boolean;
  readonly copies: readonly StoredCheckResult[];
  /** The entities the check read that the person may export; only where `readNodes` asked and the access hides a type. */
  readonly nodes?: readonly GraphNode[];
}

/** The members of a request that reach the gate or read the caller's records for it, each bound to a caller, a trace ID and (for a read) an abort signal. */
export type RequestGate = Pick<ExtensionRequest, 'readElements' | 'readSourceElements' | 'askRunner' | 'askSourceReadable' | 'investigationReadable' | 'investigationIdentity' | 'investigationAnchor' | 'askPatterns' | 'askPatternFind' | 'policyVersion' | 'sourceReadable' | 'mayReveal' | 'sourceGranted' | 'checkStored' | 'policyMasks' | 'hiddenTypesNow'>;


/** How a unit is given: a fixed text, or the property that holds it. */
export type AnalysisUnitRole = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'property'; readonly property: string };

/** The roles the mapping gives a source for analysis. Type and property names come from the mapping; nothing here names a domain. `hasTime` says that the mapping gives the link a time (a time property of its own, or for a relationship its observed-at property). */
export interface AnalysisRoles {
  /** The entity types that carry the actor role (the parties of a link). */
  readonly actors: readonly string[];
  /** The entity types that carry the identifier role, with the property that holds the value and the mapping's class for it when the mapping names them. */
  readonly identifiers: readonly { readonly entityType: string; readonly valueProperty?: string; readonly valueClass?: string }[];
  /** The relationship types the mapping gives a value property. */
  readonly relationships: readonly { readonly type: string; readonly valueProperty: string; readonly timeProperty?: string; readonly unit?: AnalysisUnitRole; readonly hasTime: boolean }[];
  /** The entity types that stand for a link between two others. */
  readonly intermediaries: readonly { readonly entityType: string; readonly firstLeg: string; readonly secondLeg: string; readonly valueProperty?: string; readonly timeProperty?: string; readonly unit?: AnalysisUnitRole; readonly hasTime: boolean }[];
}


/** How a pattern of a pack runs: its own definition, which the gate compiles, or a preset of a built-in template with the bindings the pack gives it. Neither holds query text. */
export type PackPatternForm = { readonly kind: 'definition'; readonly definition: PatternDefinition } | { readonly kind: 'preset'; readonly template: PresetTemplate; readonly parameters: Readonly<Record<string, string>> };

/** One pattern of a pack: its id, its label, the entity type it starts from, and how it runs. */
export interface PackPattern {
  readonly id: string;
  readonly label: string;
  readonly anchorType: string;
  readonly form: PackPatternForm;
}

/** The patterns of a source's pack, in the order the pack lists them, and a value-free hash of that ordered list: a position in the list holds only under the version it was taken from. */
export interface PackPatternList {
  readonly version: string;
  readonly patterns: readonly PackPattern[];
}

/** What the mapping says an entity type carries for screening: the property keys of its names and the property keys of its identifiers, each with its kind. */
export interface ScreeningRoles {
  readonly names: readonly string[];
  readonly identifiers: readonly { readonly property: string; readonly kind: string }[];
}

/** Whether a stored record is held back from this person: the policy masks what they read and the record was not made masked. A host that cannot say holds it back. */
export const withheldByPolicy = async (request: Pick<ExtensionRequest, 'policyMasks'>, madeMasked: boolean): Promise<boolean> => !madeMasked && ((await request.policyMasks?.()) ?? true);

/** Whether an error is the refusal of work made under another access than it started with: the application's own error or an extension's refusal. */
export function isAccessChanged(error: unknown): boolean {
  const held = typeof error === 'object' && error !== null ? (error as { readonly code?: unknown; readonly reason?: unknown; readonly details?: { readonly reason?: unknown } }) : undefined;
  return held?.code === 'CONFLICT' && (held.details?.reason ?? held.reason) === 'read-access-changed';
}

/**
 * Why the application cannot stand by the type rules of a source: the recorded ones are others, or the record could not be read. It is a failure and no decision about a person, so whoever catches what
 * a member of the request throws lets it through.
 */
export type RulesFailure = 'unrecorded' | 'unread';

/** Read from a property of the error, since an extension may hold its own copy of this package. */
export const rulesFailureOf = (thrown: unknown): RulesFailure | undefined =>
  thrown instanceof Error && 'rulesFailure' in thrown && (thrown.rulesFailure === 'unrecorded' || thrown.rulesFailure === 'unread') ? thrown.rulesFailure : undefined;

/** The first statement of a `catch` that would otherwise make an answer of what was thrown. */
export const rethrowRulesFailure = (thrown: unknown): void => {
  if (rulesFailureOf(thrown) !== undefined) throw thrown;
};

/** A failure that decides nothing about the caller: a check that could not be made, and not one that refused. */
export const isFault = (error: unknown): boolean => (error as { readonly code?: unknown } | null | undefined)?.code === 'INTERNAL_ERROR';

/** The caller's policy version for a source now, or `undefined` when it cannot be resolved, so a route that binds a record to it refuses. A host's refusal of a changed access and a failure of the type rules are not such a failure, and are thrown as they are, and neither is a decision that could not be made, which is no refusal of anyone. */
export const sourceVersionNow = async (request: Pick<ExtensionRequest, 'policyVersion'>, sourceId: string): Promise<string | undefined> => {
  try {
    return await request.policyVersion?.(sourceId);
  } catch (error) {
    if (isAccessChanged(error) || isFault(error)) throw error;
    rethrowRulesFailure(error);
    return undefined;
  }
};

/** The key under which `sensitiveKeys` names the title of an entity type that is built from a personal property. */
export const SENSITIVE_TITLE_KEY = '(title)';

/** A relationship type of the mapping with the entity types it starts and ends at, and whether the mapping gives it an observed time (the property a window of an expansion reads). */
export interface RelationshipEnds {
  readonly type: string;
  readonly from: string;
  readonly to: string;
  readonly timed?: true;
}

/** The types of one source with the description the mapping gives each, when it gives one: the server tells which types have a meaning to quote and which have none. */
export interface TypeDescriptions {
  /** `keyed`: the identifier of an element of the type is a token the server made (its stable ID is also a personal field), so a typed value cannot stand for one. */
  readonly entityTypes: readonly { readonly type: string; readonly label: string; readonly displayName: string; readonly description?: string; readonly keyed?: boolean; /** The label and unit the mapping gives a property, by property name. */ readonly propertyDisplay?: Readonly<Record<string, { readonly label?: string; readonly unit?: string }>> }[];
  /** The ids of the derived rules the view declares. */
  readonly derivedRules?: readonly string[];
  readonly relationshipTypes: readonly { readonly type: string; readonly description?: string; /** The label and unit the mapping gives a property, by property name. */ readonly propertyDisplay?: Readonly<Record<string, { readonly label?: string; readonly unit?: string }>> }[];
}

/** The investigation and source a view belongs to and whether the personal data of its nodes is masked. */
export interface ElementsScope {
  readonly investigationId: string;
  readonly sourceId: string;
  readonly mask: boolean;
  /** Ends the read when it aborts, besides the request's own signal; the read never outlives it. */
  readonly signal?: AbortSignal;
}

/** The source whose elements are read, whether the personal data of its nodes is masked, and a signal that ends the read. */
export interface SourceElementsScope {
  readonly sourceId: string;
  readonly mask: boolean;
  readonly signal?: AbortSignal;
}

/** The references of the elements of a view, of the four kinds a read by references takes, in any number. */
export type ElementRefs = Pick<ReadRefsRequest, 'entities' | 'edges' | 'aggregates' | 'derived'>;

/** The source a run is made on and whether the personal data of the nodes of its result is masked. */
export interface AskRunScope {
  readonly sourceId: string;
  readonly mask: boolean;
}

/** What a run of an intent came to: the result, or the refusal of the gate with the code and details the manual route gives, never a partial result. */
export type AskRun = { readonly status: 'ok'; readonly result: AskRunResult } | { readonly status: 'refused'; readonly refusal: ExtensionRefusalFields };

/** What a runner runs: a template with its parameters, or the file query of an intent of the Ask folder with the entities' values as text (the gate takes the query from the folder, never from here). */
export type AskRunInput =
  | { readonly templateId: (typeof ASK_TEMPLATE_IDS)[number] | typeof SAVED_PATTERN_TEMPLATE_ID | typeof PACK_PATTERN_TEMPLATE_ID; readonly params: unknown }
  | { readonly fileQuery: { readonly intent: string; readonly values: Readonly<Record<string, string>> } };

/** What a resumed read came to: the next page, or the refusal of the gate with the code and details the manual route gives, never a partial result. */
export type AskResumeRun = { readonly status: 'ok'; readonly result: AskResumeResult } | { readonly status: 'refused'; readonly refusal: ExtensionRefusalFields };

/** What a narrowed search came to: the answer with the scope it was narrowed to, or the refusal of the gate with the code and details the manual route gives, never a partial result. */
export type AskNarrowedSearchRun = { readonly status: 'ok'; readonly result: AskNarrowedSearchResult } | { readonly status: 'refused'; readonly refusal: ExtensionRefusalFields };

/** The searchable properties of a source for the request's mask, or the refusal of the access check (`NOT_FOUND` for a source that is not configured or not the caller's). */
export type AskSearchableRun = { readonly status: 'ok'; readonly types: readonly AskSearchableType[] } | { readonly status: 'refused'; readonly refusal: ExtensionRefusalFields };

/**
 * What a call of the runner may carry besides its input: a signal that stops this call's read on the source (the request's own signal stops it too), and a deadline in milliseconds, a positive safe integer of at most
 * 2^31-1, that stops it when it passes; a deadline only shortens a read, never extends the gate's own. Nothing else is a member, so no query text, actor, source, mask or parameter can be sent. A malformed member is refused
 * as invalid input with nothing read, and a call stopped by either is cancelled, with no result.
 */
export interface AskCallOptions {
  readonly signal?: AbortSignal;
  readonly deadlineMs?: number;
}

/** The options of `run`: those of every call, and `continue`, which only a verified token sets. */
export interface AskRunOptions extends AskCallOptions {
  readonly continue?: boolean;
}

export interface AskRunner {
  /** The most rows a page of this source holds now, a saved limit included: what an extension sizes a turn by, so that nothing keeps the page it was configured with. Absent where the application does not say. */
  readonly pageInForce?: () => Promise<number | undefined>;
  /** Runs a template with the parameters of the input, or a file query of the Ask folder with its values, as the service of the manual route would; `continue` is set only by a verified token and lets a heavy run read its bounded page. */
  run(asked: AskRunInput, options?: AskRunOptions): Promise<AskRun>;
  /**
   * Reads the next page of an expansion or of a group of a search with the cursor the core issued for the page before it, as the manual route's next page does: the core's cursor binding verifies it (source, caller,
   * policy version, operation, mask and parameters), a cursor that does not verify is refused with nothing read, and the page is bounded and audited as a first page is. It takes the input and the cursor and nothing
   * else, so no query text can be sent. Absent when the edition does not provide it.
   */
  readonly resume?: (asked: AskResumeInput, options?: AskCallOptions) => Promise<AskResumeRun>;
  /**
   * Runs a search narrowed to one group, or to one property of the `exact` or `related` group, as the manual route's search would for that group: through the same search service and templates, bounded and audited, with
   * the property checked against the mapping's searchable list for the group (a property that is not on it is refused with nothing read) and the answer stating what it was narrowed to. It takes the search parameters and
   * the narrowing and nothing else, so no query text can be sent. Absent when the edition does not provide it.
   */
  readonly searchNarrowed?: (asked: AskNarrowedSearchInput, options?: AskCallOptions) => Promise<AskNarrowedSearchRun>;
  /**
   * The properties the mapping marks searchable, by entity type and group, for the source and mask of the scope, read from the live mapping: no value and no read of the source. The properties the mapping marks as personal data
   * are left out of every list when the scope is masked, and a type left with none is absent. A source that is not configured and one the caller may not read are the same `NOT_FOUND`, before anything is read. Absent when the edition does not provide it.
   */
  readonly searchableProperties?: () => Promise<AskSearchableRun>;
}

export type ExtensionRouteMethod = 'GET' | 'POST';

/** The media type of a streamed response: one JSON object a line (NDJSON). A client asks for it with `Accept`; any other client gets the JSON answer. */
export const EXTENSION_STREAM_MEDIA_TYPE = 'application/x-ndjson';
/** The event names the core owns: the last line of a stream, which carries the route's answer, and the line of a failure after the first event. A route's own events never use them. */
export const EXTENSION_STREAM_RESERVED_EVENTS = ['answer', 'error'] as const;

/** What makes a route streamable: the events it may send while its handler runs, and how long a stream may stay open. */
export interface ExtensionRouteStream {
  /** The route's own events: the strict schema of the members of each event, by the event's name (the `event` member itself is added by the core). Never `answer` or `error`. */
  readonly events: Readonly<Record<string, ZodType>>;
  /** The longest a stream stays open, in milliseconds; after that the core ends it with an `error` event and the request's abort signal fires. */
  readonly maxMs: number;
}

export interface ExtensionRoute {
  readonly method: ExtensionRouteMethod;
  readonly url: string;
  readonly permission: ExtensionRoutePermission;
  /** The capability a person needs to call the route; the application refuses anyone without it before the handler runs. Every route of an AI feature declares `ai`. */
  readonly capability?: 'ai';
  /** The largest request body in bytes this route takes; absent, the application's default applies. */
  readonly bodyLimit?: number;
  /** A `GET` that can change stored data or files: with a session it asks for the session's proof, as a change does. */
  readonly changesOnRead?: true;
  /** The strict schema of the path parameters; a value that does not fit is `INVALID_REQUEST` and the handler does not run. */
  readonly params?: ZodType;
  /** The strict schema of the query string; a value that does not fit is `INVALID_REQUEST` and the handler does not run. */
  readonly query?: ZodType;
  /** A route about one investigation of the caller: the path parameter that names it and the code a miss is answered with, before the handler runs. The request then carries `investigation` with the source of the record. */
  readonly investigation?: { readonly param: string; readonly missing: 'NOT_FOUND' | 'ACCESS_DENIED' };
  /**
   * Set where the page keeps what the route answers: the application adds `answerTagFields`, from the decision on the source made while the request was answered, to the answer, whose source is the `sourceId` of the body or that of the investigation
   * of the path; for `answer`, to the answer by its own `sourceId`; for `items`, to each of the answer's `items`, by the item's `sourceId`. The response schema takes the fields.
   */
  readonly answerTags?: 'body' | 'investigation' | 'answer' | 'items';
  /** Required for a `POST` route and refused on a `GET` route: the strict schema of the body. */
  readonly requestSchema?: ZodType;
  readonly responseSchema: ZodType;
  /** The HTTP status of the route's answer when it is not 200: 201 for a request that created what it names, 202 for a request that was accepted and is carried out after the answer. */
  readonly successStatus?: 201 | 202;
  /**
   * A route whose answer is a file: its `responseSchema` is then the strict schema of a file answer (`bytes`, `filename` and `mediaType`), and the application sends exactly those bytes with an attachment header of that name, only when the answer
   * is valid; every refusal and every invalid answer is the ordinary error answer, with no attachment header and no byte of the file. Only for a `GET` route with neither a stream nor idempotency: the application refuses to start otherwise.
   */
  readonly download?: true;
  /** The action under which a refusal of this route's own reads of a source or its elements is recorded, those of work it starts too; absent, that of the read by references. */
  readonly refusalAction?: string;
  /** The reason of the `ACCESS_DENIED` when the person's access changed while an answer with values was made, so it is not given. */
  readonly lostAccessReason?: AccessDeniedReason;
  /** Every read the handler makes of a source is made under one decision, its first: a later read under another access is `CONFLICT`, `read-access-changed`, so no answer mixes two. */
  readonly oneDecision?: true;
  /** A route that may send events before its answer to a client that asked for a stream. Never together with `idempotent`: the application refuses to start. */
  readonly stream?: ExtensionRouteStream;
  /** The AI feature the route belongs to, so that the application can hold it to the console's switch. */
  readonly feature?: AiFeature;
  /** False when the feature of the route is switched off: the application then reads nothing of the request, as with the switch off, and the handler gives the refusal. Absent, the route is live. */
  readonly active?: () => boolean;
  /** A route a retry could repeat: the application requires an `Idempotency-Key`, runs the handler once per person and key, and replays its answer; `sourceOf` names the source the request is about. */
  readonly idempotent?: {
    /** The source the request is about: from the body, or, for a route that declares an `investigation`, the source of that investigation, which is given here. */
    readonly sourceOf: (body: unknown, investigation?: { readonly id: string; readonly sourceId: string }) => string;
    /**
     * Asked before a stored answer is replayed, with the request as it is now, so a replay is authorized like a new call. False refuses the replay as a lost access, and the refusal is recorded `denied` unless the check recorded it
     * itself. `unavailable` refuses it the same way for a reason that is not the person's access, such as a feature that is off, and records nothing.
     */
    readonly recheck?: (request: ExtensionRequest) => Promise<boolean | 'unavailable'>;
    /**
     * `facts`: the stored answer holds IDs and facts of what was made and no element and no count, so it is replayed to a person the source's decision hides a type from. Absent, a stored success is never replayed to such a person:
     * the repeat is `CONFLICT`, and a new key runs it. A function: the references the stored answer was made from, taken from the request and the answer; it is replayed to such a person only while all of them still come back.
     */
    readonly restricted?: 'facts' | ((body: unknown, answer: unknown) => StoredElements);
    /** True for an answer that must not be kept, such as the failure of a provider: a retry with the key runs again. */
    readonly retryable?: (answer: unknown) => boolean;
    /** Called when the handler's answer was made and could not be stored for replay, before the caller is answered `INTERNAL_ERROR`: the key is forgotten, so a retry runs the handler again. A rejection is logged and changes nothing. */
    readonly notKept?: (answer: unknown, request: ExtensionRequest) => Promise<void>;
    /** True where the handler stores something a repeat must not make again: a refusal at the last look is then kept under the key in place of the answer. */
    readonly commits?: boolean;
  };
  readonly handler: (request: ExtensionRequest) => Promise<unknown>;
}

export interface ExtensionRouteGroup {
  readonly routes: readonly ExtensionRoute[];
}

/** The budgets of a source that a file of the extension can be checked against at start-up. */
export interface ConfigureSourceBudgets {
  readonly maxHops: number;
  readonly pathResultsCap: number;
  readonly maxPage: number;
}

/** What the application tells the extension when it configures it: the ids of the sources of the mapping file and, for each, the budgets its files are checked against. */
export interface ConfigureContext {
  readonly sourceIds: readonly string[];
  /** Which AI features are on, as the application decided from the environment; absent, all are on. */
  readonly features?: { readonly ask: boolean; readonly summary: boolean; readonly assistant: boolean };
  /** Whether the agent is wanted (the build has it and the switch is not `off`), whether the operator set the switch `on` explicitly, which turns an agent that cannot be configured into a start-up stop, and whether the extension is loaded for the agent alone, when the provider features' routes are not mounted. Absent, no agent is composed. */
  readonly agent?: { readonly wanted: boolean; readonly explicit: boolean; readonly only: boolean };
  /** The extension is loaded for the evidence settings alone: no provider feature wants it and the agent is not wanted. It then has nothing of its own to serve. Absent or false, it serves what it served before. */
  readonly evidenceOnly?: boolean;
  readonly budgets?: Readonly<Record<string, ConfigureSourceBudgets>>;
  /** The retention settings an extension acts on; absent, or with no `evidencePacksDays`, the operator set none and evidence packs are kept for ever. */
  readonly retention?: { readonly evidencePacksDays?: number };
  /** The types of each source with the description the mapping gives each, so that the extension can say at start-up which descriptions it will not use. */
  readonly typeDescriptions?: Readonly<Record<string, TypeDescriptions>>;
  /** For each source, what a type rule hides from each role that may use the AI features, so that the extension can say at start-up which of the operator's texts name some of it. */
  readonly hiddenTypesByRole?: Readonly<Record<string, Readonly<Partial<Record<NonNullable<ResolvedPrincipal['role']>, HiddenTypes>>>>>;
  /**
   * Given to the sign-in code alone: the mode and provider the mapping names, the origin browsers use, as `server.public_url` gave it, the organization's name,
   * the `auth.session`, `auth.lockout` and `auth.sign_in_limits` blocks as written, the allowlist of `auth.break_glass`, the name of the variable `auth.totp_key_env` gives and the `links` block.
   */
  readonly signIn?: SignInSettings & { readonly publicOrigin: string; readonly organization?: string; readonly session?: unknown; readonly lockout?: unknown; readonly limits?: unknown; readonly totpKeyEnv?: string; readonly breakGlass?: { readonly allowedCidrs?: readonly string[] }; readonly links?: LinkSettings };
}

export interface ConfigureWarning {
  readonly event: string;
  readonly message: string;
}

export type ConfigureOutcome = { readonly ok: true; readonly warnings?: readonly ConfigureWarning[] } | { readonly ok: false; readonly problems: readonly string[] };

/** The one method of the API's logger an extension may use. */
export interface ExtensionLogger {
  readonly warn: (fields: Readonly<Record<string, unknown>>, message: string) => void;
  /** Says what a task did; the application's logger has it, and an extension must not need it. */
  readonly info?: (fields: Readonly<Record<string, unknown>>, message: string) => void;
  /** Says that a task failed; the application's logger has it, and an extension must not need it. */
  readonly error?: (fields: Readonly<Record<string, unknown>>, message: string) => void;
}

/** One write to a store of the extension. Only its ids are logged when it fails, never what it writes. It is written once or, after a failed try, again, and it can be lost on a stop or a full queue, so it must be safe to write twice. */
export interface RecordJob {
  readonly ids: Readonly<Record<string, string>>;
  write(signal?: AbortSignal): Promise<void>;
}

export interface RecordQueue {
  /** Takes the job and returns at once; it never throws. */
  enqueue(job: RecordJob): void;
}

/** What the extension's stores are given when they are opened: the application's own database login and the limits that login's pool keeps. */
export interface StoreContext {
  readonly databaseUrl: string;
  readonly poolSize: number;
  readonly connectionTimeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly queryTimeoutMs: number;
  /** Makes the socket one connection uses, so a store looks the database name up through the application's address cache; absent, each connection looks the name up itself. */
  readonly connectionStream?: () => Socket;
  /** Makes the version 7 uuid of a row. */
  readonly newId: () => string;
  readonly onConnectionError: () => void;
  /** The configured time the durable audit writer is given for one event (`NEBURYX_AUDIT_WRITE_TIMEOUT_MS`); absent, the ceiling of that setting. */
  readonly auditWriteTimeoutMs?: number;
}

/** What the removal of old run records needs: the application's own database login and limits, its audit writers, its logger and the settings' environment. */
export interface RunRecordRemovalContext extends StoreContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly durable: AuditSink;
  readonly queued: AuditSink;
  readonly logger: ExtensionLogger;
}

export interface RunRecordRemoval {
  /** Ends the timer, waits for a pass under way and ends the connections. */
  close(): Promise<void>;
}

/** Removes old run records at once and then on an interval, whatever the AI settings say. A failure is logged, never thrown from a pass. */
export type OpenRunRecordRemoval = (context: RunRecordRemovalContext) => RunRecordRemoval;

export interface MountedStores {
  /** Ends the stores' connections and timers; a second call does nothing. */
  close(): Promise<void>;
  /** Ends the runs this process owns, each with its closing event, and closes their stores; called first on shutdown, while the sources and the audit queues are still open. */
  stopRuns?(): Promise<void>;
  /** Start-up checks that only warn; the application awaits it before it serves. It never throws. */
  ready?(): Promise<void>;
  /** Why the process must not start with what the stores hold, one sentence each and none with a value; the application awaits it before it serves. */
  startProblems?(): Promise<readonly string[]>;
}

/** The streams a command line command writes to. */
export interface ExtensionCommandIo {
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
}

/** A person at the terminal of a command. Both calls fail when the input ends or the person interrupts, with the terminal restored. */
export interface ExtensionCommandTerminal {
  ask(question: string): Promise<string>;
  /** As `ask`, and what is typed is shown nowhere. */
  askSecret(question: string): Promise<string>;
}

/** What a command that works on an installation is given: its identity settings, its application database and the durable audit writer. It is given no way to read a source. */
export interface ExtensionCommandDeployment {
  /** The mode the database stores, which is the one the configuration names. */
  readonly identityMode: IdentityMode;
  readonly organization: string | null;
  /** The settings of sign-in a command needs; absent where no mode is set, and each part absent when the configuration does not give it or it is not allowed. */
  readonly signIn?: { readonly publicOrigin?: string; readonly totpKeyEnv?: string; readonly links?: LinkSettings };
  /** The sources the mapping names, each with the names of its entity types. */
  readonly sources: readonly { readonly id: string; readonly entityTypes: readonly string[] }[];
  readonly database: StoreContext;
  /** Resolves only once the row is committed; with `options.transaction` it is inserted through the command's transaction and commits or rolls back with it. */
  readonly audit: AuditSink;
  /** Absent unless both standard input and standard output are terminals. */
  readonly terminal?: ExtensionCommandTerminal;
}

/** A command of the `neburyx` command line that an extension provides, resolving to the exit code of the process. */
export interface ExtensionCommand {
  readonly name: string;
  readonly usage: string;
  /** The command works on an installation: it runs only when the configuration and the database agree, and is given `ExtensionCommandDeployment`. Absent, no configuration is read and no database is opened. */
  readonly needsDeployment?: boolean;
  readonly run: (args: readonly string[], env: Readonly<Record<string, string | undefined>>, io: ExtensionCommandIo, deployment?: ExtensionCommandDeployment) => Promise<number>;
}

/** A task of the job runner that an extension provides: its name, a cron schedule and what it runs. */
export interface ExtensionTask {
  readonly name: string;
  /** A cron expression, as the job runner reads it. */
  readonly schedule: string;
  readonly run: () => Promise<void>;
  /** The task also runs once when the application starts. */
  readonly runAtStart?: boolean;
  /** The queue its jobs run in, one at a time, so a run at start and a run of the schedule never overlap, in this process or another. */
  readonly queue?: string;
  /** The key its jobs are queued under, so that a job waiting under it is replaced instead of added. */
  readonly jobKey?: string;
  /** How many times a failed job is tried; with 1 the next run of the schedule is the next try. */
  readonly maxAttempts?: number;
}

/** What the application hands an extension to build its tasks: the audit writer for privileged actions (an event inserted through the transaction it is given) and the logger. */
export interface ExtensionTaskContext {
  readonly audit: AuditSink;
  readonly logger: ExtensionLogger;
  /** The audit retention in force, read at each call. */
  readonly auditRetention: ReadRetention;
}

/** One account of the directory, as the account store holds it. */
export interface DirectoryAccount {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  readonly role: 'administrator' | 'investigator' | 'viewer' | null;
  readonly status: 'active' | 'disabled';
  readonly lastActiveAt: string | null;
  readonly signInName: string | null;
  readonly locked: boolean;
  readonly breakGlass: boolean;
  readonly version: number;
  /** The person's grants on the sources the request named, and on no other. */
  readonly grants: readonly { readonly sourceId: string; readonly viewSensitive: boolean }[];
}

/** A person's grants as stored, of every source, and the version they are at. */
export interface PersonGrantsRead {
  readonly role: 'administrator' | 'investigator' | 'viewer' | null;
  readonly disabled: boolean;
  readonly version: number;
  readonly grants: readonly { readonly sourceId: string; readonly viewSensitive: boolean }[];
}

export interface PersonGrantsSave {
  readonly personId: string;
  readonly actorId: string;
  readonly traceId: string;
  readonly expectedVersion: number;
  readonly changes: readonly { readonly sourceId: string; readonly held: boolean; readonly sensitive: boolean }[];
  /** The sources the application has configured: a change of any other is refused. */
  readonly configured: readonly string[];
  /** Called once the rows are locked and before anything is written: it rejects when the caller may no longer make this change. */
  readonly confirm: () => Promise<void>;
}

export type PersonGrantsSaveOutcome =
  | { readonly outcome: 'saved'; readonly version: number }
  | { readonly outcome: 'refused'; readonly refusal: 'unknown-person' | 'not-allowed' | 'grants-changed' | 'source-not-configured' | 'person-disabled' | 'sensitive-not-allowed' | 'not-recorded' };

/** Reads and changes the grants of one person; every change and its audit event are stored in one transaction. */
export interface PersonGrantsStore {
  read(personId: string): Promise<PersonGrantsRead | undefined>;
  save(request: PersonGrantsSave): Promise<PersonGrantsSaveOutcome>;
}

export interface InviteIssue {
  readonly name: string;
  readonly email: string;
  readonly signInName: string;
  readonly role: 'administrator' | 'investigator' | 'viewer';
  readonly actorId: string;
  readonly traceId: string;
  /** Called once the caller's account is held and before anything is written: it rejects when the caller may no longer invite. */
  readonly confirm: () => Promise<void>;
}

export type InviteIssued =
  | { readonly outcome: 'created'; readonly id: string; readonly link: string; readonly expiresAt: Date }
  | { readonly outcome: 'refused'; readonly refusal: 'name-in-use' | 'invite-open' | 'not-allowed' | 'not-recorded' };

export interface InviteListRequest {
  /** The last invite of the page before: its place in the order, newest first. */
  readonly after: { readonly at: string; readonly id: string } | undefined;
  readonly limit: number;
  readonly days: number;
  /** The account whose invites alone are read; absent, everyone's. */
  readonly issuedBy?: string | undefined;
}

export interface InviteListRead {
  readonly invites: readonly {
    readonly id: string;
    /** Where this invite stands in the order, to start the next page after it. */
    readonly at: string;
    readonly email: string | null;
    readonly signInName: string;
    readonly role: 'administrator' | 'investigator' | 'viewer';
    /** The issuer's name; null for a command on the host. */
    readonly issuerName: string | null;
    readonly expiresAt: Date;
    readonly expired: boolean;
    readonly usedAt: Date | null;
  }[];
  /** How many invites can still be used, over every page. */
  readonly open: number;
  /** With `issuedBy`, how many recovery links that account issued can still be used; otherwise none. */
  readonly openRecoveryLinks: number;
  /** Whether an invite older than the days listed exists. */
  readonly older: boolean;
}

/** `closed`: expired or taken back already. `unknown`: no invite has this id. */
export type InviteRevoked = 'revoked' | 'used' | 'closed' | 'unknown' | 'not-allowed' | 'not-recorded';

export interface RecoveryIssue {
  readonly personId: string;
  readonly purpose: 'password_reset' | 'mfa_reset';
  readonly actorId: string;
  readonly traceId: string;
  /** The look at the caller, taken while their account and the person's are held. */
  readonly confirm: () => Promise<void>;
}

/** `not-editable`: the caller asked for themself. `not-recorded`: nothing was changed. */
export type RecoveryIssued =
  | { readonly outcome: 'created'; readonly link: string; readonly expiresAt: Date }
  | { readonly outcome: 'refused'; readonly refusal: 'unknown-person' | 'not-editable' | 'account-disabled' | 'key-mismatch' | 'not-allowed' | 'not-recorded' };

/** The invites of a user-based deployment; every change and its audit event are stored in one transaction. */
export interface UserInvitesStore {
  issue(request: InviteIssue): Promise<InviteIssued>;
  /** One recovery link for one account, ending its earlier ones, its sessions and its lockout. */
  recover(request: RecoveryIssue): Promise<RecoveryIssued>;
  list(request: InviteListRequest): Promise<InviteListRead>;
  revoke(request: { readonly id: string; readonly actorId: string; readonly traceId: string; readonly confirm: () => Promise<void> }): Promise<InviteRevoked>;
}

export interface RoleChange {
  readonly personId: string;
  readonly actorId: string;
  readonly traceId: string;
  readonly role: 'administrator' | 'investigator' | 'viewer';
  readonly expectedVersion: number;
  /** The look at the caller, taken while their account is held. */
  readonly confirm: () => Promise<void>;
}

/** `unchanged`: the account already has the role, and nothing was written. `not-recorded`: nothing was changed. */
export type RoleChanged =
  | { readonly outcome: 'saved' | 'unchanged'; readonly version: number }
  | { readonly outcome: 'refused'; readonly refusal: 'unknown-person' | 'account-disabled' | 'stale-version' | 'last-administrator' | 'not-allowed' | 'not-recorded' };

export interface StatusChange {
  readonly personId: string;
  readonly actorId: string;
  readonly traceId: string;
  readonly status: 'active' | 'disabled';
  readonly expectedVersion: number;
  /** The look at the caller, taken while their account is held. */
  readonly confirm: () => Promise<void>;
}

export type StatusChanged =
  | { readonly outcome: 'saved' | 'unchanged'; readonly version: number }
  | { readonly outcome: 'refused'; readonly refusal: 'unknown-person' | 'stale-version' | 'last-administrator' | 'sign-in-name-in-use' | 'invite-open' | 'not-allowed' | 'not-recorded' };

export interface OwnerTransfer {
  /** The disabled account the investigations are moved from. */
  readonly personId: string;
  readonly toUserId: string;
  readonly actorId: string;
  readonly traceId: string;
  readonly expectedVersion: number;
  /** The look at the caller, taken while their account is held. */
  readonly confirm: () => Promise<void>;
  /** Moves every investigation of `personId`, with its draft, to `toUserId` in the transaction of the change, and answers what it moved. */
  readonly move: (transaction: AuditTransaction) => Promise<readonly { readonly id: string; readonly sourceId: string }[]>;
}

export type OwnerTransferred =
  | { readonly outcome: 'saved'; readonly version: number }
  | { readonly outcome: 'refused'; readonly refusal: 'unknown-person' | 'account-active' | 'stale-version' | 'recipient-not-eligible' | 'not-allowed' | 'not-recorded' };

/** The changes an Administrator makes to the accounts of a user-based deployment; each and its audit event are stored in one transaction. */
export interface AccountChangesStore {
  setRole(change: RoleChange): Promise<RoleChanged>;
  setStatus(change: StatusChange): Promise<StatusChanged>;
  transferInvestigations(change: OwnerTransfer): Promise<OwnerTransferred>;
}

interface TeamChange {
  readonly actorId: string;
  readonly traceId: string;
  /** The look at the caller, taken while their account is held. */
  readonly confirm: () => Promise<void>;
}

export interface TeamCreate extends TeamChange {
  /** Trimmed and checked by the route. */
  readonly name: string;
}

export interface TeamRename extends TeamCreate {
  readonly teamId: string;
  readonly expectedVersion: number;
}

export interface TeamRemoval extends TeamChange {
  readonly teamId: string;
  readonly expectedVersion: number;
}

/** One person added to, or removed from, one team. */
export interface TeamMembership extends TeamRemoval {
  readonly personId: string;
}

type TeamRefusal = 'unknown-team' | 'stale-version' | 'not-allowed' | 'not-recorded';

/** `unchanged`: the team already has the name, and nothing was written. `not-recorded`: nothing was changed. */
export type TeamSaved = { readonly outcome: 'saved' | 'unchanged'; readonly id: string; readonly version: number } | { readonly outcome: 'refused'; readonly refusal: TeamRefusal | 'team-name-in-use' };

export type TeamRemoved = { readonly outcome: 'removed' } | { readonly outcome: 'refused'; readonly refusal: TeamRefusal };

/** `unchanged`: the person already was, or was not, a member, and nothing was written. */
export type TeamMemberSaved = { readonly outcome: 'saved' | 'unchanged'; readonly id: string; readonly version: number } | { readonly outcome: 'refused'; readonly refusal: TeamRefusal | 'unknown-person' | 'person-not-eligible' };

/** The changes an Administrator makes to the teams of a user-based deployment; each and its audit event are stored in one transaction. */
export interface TeamChangesStore {
  create(change: TeamCreate): Promise<TeamSaved>;
  rename(change: TeamRename): Promise<TeamSaved>;
  remove(change: TeamRemoval): Promise<TeamRemoved>;
  addMember(change: TeamMembership): Promise<TeamMemberSaved>;
  removeMember(change: TeamMembership): Promise<TeamMemberSaved>;
}

export interface DirectoryRequest {
  /** The id of the account the page starts after; absent for the first page. */
  readonly after: string | undefined;
  readonly limit: number;
  /** The sources whose grants may be read. */
  readonly readable: readonly string[];
  /** Also count the accounts last active at or after this time. */
  readonly activeSince?: string;
  /** The longest the database may take over this read. */
  readonly timeoutMs?: number;
}

/** The accounts of the identity mode, ordered by name and then id with the emergency account last, read together with their exact number. */
export interface DirectoryRead {
  /** In user-based mode: how many invites can still be used. */
  readonly openInvites?: number;
  readonly mode: 'user_based' | 'sso';
  readonly total: number;
  /** The accounts last active since `activeSince`; absent when the request did not ask. */
  readonly active?: number;
  readonly accounts: readonly DirectoryAccount[];
  /** The name the account named by `after` has now; absent when it is no longer listed, and then there are no accounts. */
  readonly anchorName?: string | undefined;
}

/** One saved version of a source's limits. */
export interface SavedLimits {
  readonly version: number;
  readonly values: Readonly<Record<AdminLimitKey, number>>;
}

export interface SavedLimitsVersion extends SavedLimits {
  /** The name of the person who saved it, null when no account of theirs is left. */
  readonly updatedBy: string | null;
  readonly updatedAt: string;
}

interface SourceLimitsSave {
  readonly sourceId: string;
  /** The version the change was made from, 0 while nothing is saved. */
  readonly expectedVersion: number;
  readonly userId: string;
  /** The values of the next version, from the newest saved one, or none where nothing changes. A throw refuses the save. */
  readonly next: (current: SavedLimits | undefined) => SavedLimits['values'] | undefined;
  /** Runs in the write's own transaction, after the row and before the commit: a throw keeps nothing. */
  readonly beforeCommit: (transaction: AuditTransaction) => Promise<void>;
}

/** What a save came to: `stale` when the source has another version by now, `unchanged` when there was nothing to write. */
type SourceLimitsSaved = { readonly outcome: 'saved' | 'unchanged'; readonly version: number } | { readonly outcome: 'stale' };

/** The saved limits of the sources. A read that fails rejects: the caller then says the limits are unavailable and never passes the mapping file's values off as current. */
export interface SourceLimitsStore {
  /** The newest version of each of these sources; a source with none is absent. */
  readonly current: (sourceIds: readonly string[]) => Promise<ReadonlyMap<string, SavedLimits>>;
  /** At most `limit` versions of a source, newest first, those below `before` where it is given. */
  readonly versions: (sourceId: string, page: { readonly limit: number; readonly before?: number | undefined }) => Promise<readonly SavedLimitsVersion[]>;
  /** Adds the next version of a source's limits. No version is ever changed or removed. */
  readonly save: (write: SourceLimitsSave) => Promise<SourceLimitsSaved>;
}

/** What the test of one model came to. The reply itself never leaves the extension. */
export interface AiConnectionReply {
  readonly outcome: AiConnectionOutcome;
  readonly tokensIn: number | 'unknown';
  readonly tokensOut: number | 'unknown';
  /** Whether the call was handed to the model after its key was read; a request may then have left for the provider. */
  readonly sent: boolean;
}

/** One configured model, and the single short call that says whether it answers. */
export interface AiConnectionProbe {
  /** The model as the deployment names it. */
  readonly modelRef: string;
  readonly features: readonly AiFeature[];
  readonly send: (signal: AbortSignal) => Promise<AiConnectionReply>;
}

export interface TeamListRequest {
  /** The team the page starts after. */
  readonly after: string | undefined;
  readonly limit: number;
}

export interface TeamListRead {
  readonly mode: 'user_based' | 'sso';
  readonly total: number;
  readonly teams: readonly AdminTeam[];
  /** The name the team named by `after` has now; absent when it is no longer listed, and then there are no teams. */
  readonly anchorName?: string | undefined;
}

export interface TeamMembersRequest {
  readonly teamId: string;
  /** The person the page starts after. */
  readonly after: string | undefined;
  readonly limit: number;
}

export interface TeamMembersRead {
  readonly mode: 'user_based' | 'sso';
  readonly version: number;
  readonly total: number;
  readonly members: readonly AdminTeamMember[];
  /** The name the person named by `after` has now; absent when they are no longer a member, and then there are no members. */
  readonly anchorName?: string | undefined;
}

export interface ConsoleTeams {
  readonly list: (request: TeamListRequest) => Promise<TeamListRead>;
  /** Undefined where this mode has no team with that id. */
  readonly members: (request: TeamMembersRequest) => Promise<TeamMembersRead | undefined>;
  /** Absent where teams cannot be changed: in single sign-on mode they are the provider's. */
  readonly changes?: TeamChangesStore;
}

export interface ProfileExtension {
  readonly name: string;
  readonly routeGroups: readonly ExtensionRouteGroup[];
  /** The routes of sign-in, which unlike other routes see the request's headers and may set cookies and redirect. Read once, when the application is built. */
  readonly signInRoutes?: readonly SignInRoute[];
  /** Read once, after `configure`. The sign-in code gives it before any store is opened, as the application reads it before its first database write; with no sign-in mode, undefined keeps the Community default, the one local person. */
  readonly principalResolver?: () => PrincipalResolver | undefined;
  /** Current active role holders with their own grant, grouped over one authorized page. No person records cross this boundary. */
  readonly sourceAccessTotals?: (sourceIds: readonly string[]) => Promise<ReadonlyMap<string, number>>;
  readonly userDirectory?: (request: DirectoryRequest) => Promise<DirectoryRead>;
  /** The store of saved limits. With the member absent there are none and limits come from the mapping file; with it present and no store yet, the limits are unavailable. */
  readonly sourceLimits?: () => SourceLimitsStore | undefined;
  /** Whether the id is an account of the directory of this identity mode, and whether it is the emergency account; undefined when it is neither. */
  readonly directoryAccountKind?: (personId: string) => Promise<'ordinary' | 'emergency' | undefined>;
  readonly personGrants?: PersonGrantsStore;
  /** Undefined where people do not sign in with accounts of the deployment's own, and before the stores are open. */
  readonly userInvites?: () => UserInvitesStore | undefined;
  readonly accountChanges?: () => AccountChangesStore | undefined;
  /** The teams for the console and nothing else: a team gives no access. Undefined with no sign-in and before the stores are open. */
  readonly consoleTeams?: () => ConsoleTeams | undefined;
  /** Read once, after `configure`, from the sign-in code alone: the policy that decides every request when an identity mode is set. A start with a mode and without it is refused; with no mode it is never read, and the Community policy answers. */
  readonly policyProvider?: (context: PolicyContext) => PolicyProvider | undefined;
  /** Given by the sign-in code alone, after `configure`: it judges the proofs of every request. A start with a sign-in mode and without it is refused. */
  readonly requestGuard?: () => RequestGuard | undefined;
  /** The store of evidence packs, once the extension has opened it; absent before that and when the settings leave packs unavailable. A store given to the application through its seams wins over it, and the Community default is used when there is none. */
  readonly evidencePacks?: () => EvidencePackStore | undefined;
  /** The tasks of the job runner that this extension provides, asked for once at start-up; absent, it provides none. A task checks its own settings when it runs. */
  readonly maintenanceTasks?: (context: ExtensionTaskContext) => readonly ExtensionTask[];
  /** Commands of the command line that this extension provides; absent, it provides none. */
  readonly commands?: readonly ExtensionCommand[];
  readonly migrationsDirectory?: string;
  /** Hands the extension the API's own logger, before `configure` is called. */
  readonly attachLogger?: (logger: ExtensionLogger) => void;
  /** Hands the extension the audit sink of the application's queue, built after the store's sink: the events of the extension's own writers that may be lost go through it and never wait for the store. An event due with no sink attached is refused with `AUDIT_UNAVAILABLE` and is never written to a stand-in. */
  readonly attachAudit?: (sink: AuditSink) => void;
  /**
   * Hands the extension the durable audit writer of the application, before it serves a request: `record(event, options?)` resolves only once the row is committed in the built-in store (with `options.transaction`, in the caller's transaction, which then commits it), and rejects when the row cannot be stored, within `NEBURYX_AUDIT_WRITE_TIMEOUT_MS`.
   * An extension that would return data for a read it made records that read's event here first and, on a rejection, answers `new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' })`, returning nothing of the read. The writer is the application's own: the extension never closes it and never builds a second one.
   */
  readonly attachDurableAudit?: (writer: AuditSink) => void;
  /** Hands the extension the queue its stored run records are written through: a record is queued and written after the call that made it has gone on, so no call waits for its record. Absent, the extension writes its records itself. */
  readonly attachRecordQueue?: (queue: RecordQueue) => void;
  /** The classifier of the extension, once it can classify (the model is configured, the audit sink is mounted and the folder is loaded); a classifier given to the application through its seams wins over it, and the Community default is used when there is none. */
  readonly askClassifier?: () => AskClassifier | undefined;
  /** The summarizer of the extension, once it can draft; a summarizer given to the application through its seams wins over it, and the Community default is used when there is none. */
  readonly caseSummarizer?: () => CaseSummarizer | undefined;
  /** The Ask folder as it was read at start-up: undefined before `configure` has run or when it refused. */
  readonly askFolder?: () => AskFolder | undefined;
  readonly configure?: (settings: AiSettings, env: Readonly<Record<string, string | undefined>>, context: ConfigureContext) => Promise<ConfigureOutcome>;
  /** Opens the extension's own stores (its run records, threads and pending steps) with the application's own database login and its limits; the application closes the result when it stops. It opens no audit sink: the application's queue and durable writer are handed over by `attachAudit` and `attachDurableAudit`. */
  readonly openStores?: (context: StoreContext) => MountedStores;
  /** What the running AI features are configured to use; the answer to an Administrator is built from it. */
  readonly aiDataFacts?: () => AiDataFacts;
  /** One probe for each distinct model the named features use. */
  readonly aiConnectionProbes?: (features: readonly AiFeature[]) => readonly AiConnectionProbe[];
  /** Which AI features can be used now, as `GET /v1/ai/status` says; absent, none can. */
  readonly aiAvailability?: () => AiStatusResponse;
  /**
   * Whether the investigation has a saved checked list that its readers are shown, answered with the read of the investigation, which only a reader may make, so that the page needs no read of its own; undefined when it cannot tell.
   * It reads no list and returns nothing of one.
   */
  readonly hasSavedCheckedList?: (investigationId: string) => Promise<boolean | undefined>;
}

const EXTENSION_REFUSAL_NAME = 'ExtensionRefusal';

const named = z.literal(EXTENSION_REFUSAL_NAME);
/** A key a refusal of this code never carries: absent or undefined, so a value of it is not recognised. */
const none = z.undefined().optional();

const aiOffRefusalSchema = z.object({ name: named, code: z.literal('ACCESS_DENIED'), reason: z.literal('ai-off'), audited: z.boolean() });
const notInThisEditionRefusalSchema = z.object({ name: named, code: z.literal('ASK_UNSUPPORTED'), reason: z.literal('not-in-this-edition') });

const notFoundRefusalSchema = z.object({ name: named, code: z.literal('NOT_FOUND') });
const queryTimeoutRefusalSchema = z.object({ name: named, code: z.literal('QUERY_TIMEOUT'), timeoutMs: z.number().int().positive() });
const auditUnavailableRefusalSchema = z.object({ name: named, code: z.literal('AUDIT_UNAVAILABLE') });
const invalidRequestRefusalSchema = z.object({ name: named, code: z.literal('INVALID_REQUEST'), reason: z.string().min(1) });
/** The refusals of the gate's reads and of a run, which carry no more than their code, or the figures the error model allows for it. */
/** A pack that its reader may no longer have: the person's own access changed, or the source is no longer the one the pack was made from. The cause stays in the refusal's audit event, never in the answer. */
const packAccessRefusalSchema = z.object({ name: named, code: z.literal('ACCESS_DENIED'), reason: z.enum(['pack-access-changed', 'pack-source-changed']), audited: none });
const accessDeniedRefusalSchema = z.object({ name: named, code: z.literal('ACCESS_DENIED'), reason: none, audited: none });
/** The caller's session ended while the call was at work: what the application itself answers a request with no session. */
const unauthenticatedRefusalSchema = z.object({ name: named, code: z.literal('UNAUTHENTICATED'), reason: none, audited: none });
const sourceMismatchRefusalSchema = z.object({ name: named, code: z.literal('SOURCE_MISMATCH'), reason: none });
/** A waiting step of a run that cannot be described or decided now; the same refusal whatever the cause. */
const continuationUnavailableRefusalSchema = z.object({ name: named, code: z.literal('CONTINUATION_UNAVAILABLE'), reason: none });
/** A stored evidence pack that no longer matches what was stored; one refusal whatever the damage, with nothing that tells which. */
const evidencePackDamagedRefusalSchema = z.object({ name: named, code: z.literal('EVIDENCE_PACK_DAMAGED'), reason: none });
const sourceBusyRefusalSchema = z.object({ name: named, code: z.literal('SOURCE_BUSY'), reason: none });
const cursorInvalidatedRefusalSchema = z.object({ name: named, code: z.literal('CURSOR_INVALIDATED'), reason: none });
const askIntentInvalidRefusalSchema = z.object({ name: named, code: z.literal('ASK_INTENT_INVALID'), reason: none });
const budgetRefusalSchema = z.object({ name: named, code: z.literal('QUERY_BUDGET_EXCEEDED'), reason: none, maxPage: z.number().int().positive().optional(), maxHops: z.number().int().positive().optional(), pathResultsCap: z.number().int().positive().optional() });
const rateLimitedRefusalSchema = z.object({ name: named, code: z.literal('RATE_LIMITED'), reason: z.enum(RATE_LIMITED_REASONS).optional(), retryAfterMs: z.number().int().nonnegative().optional() });
const sourceUnavailableRefusalSchema = z
  .object({ name: named, code: z.literal('SOURCE_UNAVAILABLE'), reason: z.enum(SOURCE_UNAVAILABLE_REASONS), retryAfterMs: z.number().int().nonnegative().optional() })
  .refine((fields) => fields.retryAfterMs === undefined || fields.reason === 'repeated-timeouts', { message: 'only repeated-timeouts has a wait' });
/** A refusal of a run names a reason about the saved pattern it names, access that changed while it was answered, a closed investigation, a run of the caller's still in progress (with its ID, and only then) or a list already saved (with the list and its time, and only then), no other reason of `CONFLICT`. */
const EXTENSION_CONFLICT_REASONS = ['pattern-changed', 'pattern-unavailable', 'investigation-read-only', 'run-in-progress', 'record-no-longer-valid', 'run-not-ended', 'already-saved', 'pack-id-taken', 'read-access-changed'] as const;
const conflictRefusalSchema = z
  .object({ name: named, code: z.literal('CONFLICT'), reason: z.enum(EXTENSION_CONFLICT_REASONS), runId: errorDetailsSchema.shape.runId, savedListId: errorDetailsSchema.shape.savedListId, savedAt: errorDetailsSchema.shape.savedAt })
  .refine((fields) => (fields.reason === 'run-in-progress') === (fields.runId !== undefined), { message: 'a run-in-progress refusal names the run, and nothing else does' })
  .refine((fields) => (fields.reason === 'already-saved') === (fields.savedListId !== undefined) && (fields.savedListId === undefined) === (fields.savedAt === undefined), { message: 'an already-saved refusal names the saved list and its time, and nothing else does' });

const evidenceUnavailableRefusalSchema = z.object({ name: named, code: z.literal('EVIDENCE_UNAVAILABLE'), reason: z.enum(EVIDENCE_UNAVAILABLE_REASONS) });

const refusalSchemas = [
  aiOffRefusalSchema,
  notInThisEditionRefusalSchema,
  notFoundRefusalSchema,
  invalidRequestRefusalSchema,
  queryTimeoutRefusalSchema,
  auditUnavailableRefusalSchema,
  accessDeniedRefusalSchema,
  unauthenticatedRefusalSchema,
  packAccessRefusalSchema,
  sourceMismatchRefusalSchema,
  continuationUnavailableRefusalSchema,
  evidencePackDamagedRefusalSchema,
  sourceBusyRefusalSchema,
  cursorInvalidatedRefusalSchema,
  askIntentInvalidRefusalSchema,
  budgetRefusalSchema,
  rateLimitedRefusalSchema,
  sourceUnavailableRefusalSchema,
  conflictRefusalSchema,
  evidenceUnavailableRefusalSchema,
] as const;

/**
 * What a refusal is made of: the preview being off (with whether the refusal's own audit event was written), Ask not being available in this build, a thing the call names not being there, a request
 * whose parts the route cannot accept (with the reason), a call that ran out of time (with the limit), or one of the gate's refusals of a read or a run's refusals, each with the figures and the
 * reason the error model allows for its code and nothing else.
 */
export const extensionRefusalSchema = z.union(refusalSchemas);

type FieldsOf<T extends z.ZodType> = T extends z.ZodType ? Omit<z.input<T>, 'name'> : never;

export type ExtensionRefusalFields = FieldsOf<(typeof refusalSchemas)[number]>;

/** Thrown by a route handler of an extension to refuse a call; the API answers it with the code and the details it names. */
export class ExtensionRefusal extends Error {
  readonly code: ExtensionRefusalFields['code'];
  readonly reason: string | undefined;
  /** Only a refusal that is audited says whether its event was written. */
  readonly audited: boolean | undefined;
  readonly timeoutMs: number | undefined;
  readonly retryAfterMs: number | undefined;
  readonly maxPage: number | undefined;
  readonly maxHops: number | undefined;
  readonly pathResultsCap: number | undefined;
  readonly runId: string | undefined;
  readonly savedListId: string | undefined;
  readonly savedAt: string | undefined;

  constructor(fields: ExtensionRefusalFields) {
    super();
    this.name = EXTENSION_REFUSAL_NAME;
    const held: { code: string; reason?: string; audited?: boolean; timeoutMs?: number; retryAfterMs?: number; maxPage?: number; maxHops?: number; pathResultsCap?: number; runId?: string; savedListId?: string; savedAt?: string } = fields;
    this.code = fields.code;
    this.reason = held.reason;
    this.audited = held.audited;
    this.timeoutMs = held.timeoutMs;
    this.retryAfterMs = held.retryAfterMs;
    this.maxPage = held.maxPage;
    this.maxHops = held.maxHops;
    this.pathResultsCap = held.pathResultsCap;
    this.runId = held.runId;
    this.savedListId = held.savedListId;
    this.savedAt = held.savedAt;
  }
}

/**
 * The refusal a thrown value is, recognised by its shape: the enterprise code carries its own copy of this package in the image, so a class from that copy is not this one. Nothing else about the
 * value is read.
 */
export function parseExtensionRefusal(value: unknown): ExtensionRefusalFields | undefined {
  const parsed = extensionRefusalSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { name: _name, ...fields } = parsed.data;
  // a key the value holds with no value is left out, so `'audited' in refusal` means the refusal says it
  return Object.fromEntries(Object.entries(fields).filter(([, entry]) => entry !== undefined)) as ExtensionRefusalFields;
}
