import { communityDecision, type AskClassifier, type AuditSink, type CaseSummarizer, type EvidencePackStore, type PersonAuthorizationRequest, type PolicyDecision, type PolicyProvider, type PrincipalResolver, type ResolvedPrincipal, type SourceDecision } from '@neburyx/contracts';

export type Principal = ResolvedPrincipal;

export type Decision = SourceDecision;

export type { PolicyProvider };

/** What the policy decides for a person. One that says nothing of persons is read as the Community policy, except that it masks: only the Community policy, which says so itself, leaves values unmasked. */
export function personDecisionOf(policy: PolicyProvider, request: PersonAuthorizationRequest): Promise<PolicyDecision> {
  return policy.decidePerson === undefined ? Promise.resolve({ ...communityDecision(), maskSensitive: true }) : policy.decidePerson(request);
}

/** Whether the policy masks the `pii` properties this person reads. A refused decision masks: it is never read as the Community answer. */
export async function masksByPolicy(policy: PolicyProvider, principal: Principal): Promise<boolean> {
  const decision = await personDecisionOf(policy, { principal });
  return decision.allowed ? decision.maskSensitive : true;
}

export type { AuditEvent, AuditResult, AuditSink } from '@neburyx/contracts';

/** The slot limits of one source, as the gate resolved them for the read. */
interface ReadLimits {
  /** Reads one person may have in flight on the source. */
  readonly userConcurrency: number;
  /** Reads everyone together may have in flight on the source. */
  readonly sourceConcurrency: number;
  /** How long a read waits, in all, for both of its slots before it is refused as busy. */
  readonly queueWaitMs: number;
}

/** What a read is for: the data read of a person's request, the index-list read made for such a request, or a read nobody asked for (scheduled pings, start-up). The breaker lets only a data read decide whether a recovering source is well again. */
export type ReadRole = 'data' | 'index' | 'background';

/** Who a read is for: a person's own request, or an AI feature (Ask, the case summary, the assistant). AI reads share only a part of each pool of slots. */
export type ReadOrigin = 'manual' | 'ai';

/** How a read ended, as far as the circuit breaker is concerned: rows came back, the source did not answer within the time it was given, or anything else (cancelled, failed, never ran). */
export type ReadOutcome = 'answered' | 'timeout' | 'other';

/** The trip rule of one source: `failures` timeouts within `windowMs` open the breaker, and it stays open for `cooldownMs`. */
export interface BreakerLimits {
  readonly failures: number;
  readonly windowMs: number;
  readonly cooldownMs: number;
}

export interface ReadAccessRequest {
  readonly principal: Principal;
  readonly sourceId: string;
  readonly limits: ReadLimits;
  /** Every caller says what its read is for. */
  readonly role: ReadRole;
  /** Absent means a person's own read. */
  readonly origin?: ReadOrigin;
  /** The source's trip rule; a coordinator without a breaker ignores it. */
  readonly breaker?: BreakerLimits;
  /** How long a granted lease may be held before it frees itself: a duration, so that a store shared by several copies can count it on its own clock. */
  readonly leaseTtlMs: number;
  /** Aborted when the request is cancelled: a read that waits for a slot then leaves the queue and is answered `cancelled`, holding nothing. */
  readonly signal?: AbortSignal;
}

export interface ReadLease {
  /** Frees the lease's slots; a second call, or a call after the lease expired, frees nothing. The outcome is what the circuit breaker learns of the read; none counts as `other`. */
  release(outcome?: ReadOutcome): Promise<void>;
}

export type ReadAdmission =
  | { readonly status: 'granted'; readonly lease: ReadLease }
  | { readonly status: 'busy' }
  | { readonly status: 'cancelled' }
  | { readonly status: 'unavailable'; readonly reason?: 'repeated-timeouts'; readonly retryAfterMs?: number };

export interface Coordinator {
  acquireRead(request: ReadAccessRequest): Promise<ReadAdmission>;
}

export type { AskClassifier, CaseSummarizer } from '@neburyx/contracts';

export interface Seams {
  readonly policy: PolicyProvider;
  /** Where an ordinary event goes: a writer that records an event does not wait for it to be stored and does not handle its failure, because this member queues the event and never throws. */
  readonly audit: AuditSink;
  /** Where an event of a privileged action goes: written directly and awaited, so the caller sees a failure. Absent, the `audit` member is used, which is right only for a seam that has no queue. */
  readonly privilegedAudit?: AuditSink;
  /** Where the event of a read of a source goes: awaited, and a failure refuses the read, so no data leaves without its stored event. It is required: a seam without a durable writer is a type error, never a quiet queued path. The application's wiring sets it to the built-in store; a test or the `init` command names its writer. */
  readonly readAudit: AuditSink;
  readonly coordinator: Coordinator;
  /** Who a request is made by; absent, the extension's resolver when it has one, else the one local person. */
  readonly principals?: PrincipalResolver;
  /** Where Ask classifies a question; absent, the application uses the Community default, which says Ask is unavailable. */
  readonly askClassifier?: AskClassifier;
  /** Where the case summary is drafted; absent, the application uses the Community default, which says the summary is unavailable. */
  readonly caseSummarizer?: CaseSummarizer;
  /** Where evidence packs are kept; absent, the application uses the extension's store when it has one, else the Community default, which says packs are unavailable. */
  readonly evidencePacks?: EvidencePackStore;
}

export function readAuditOf(seams: Pick<Seams, 'readAudit'>): AuditSink {
  return seams.readAudit;
}

export function privilegedAuditOf(seams: Pick<Seams, 'audit' | 'privilegedAudit'>): AuditSink {
  return seams.privilegedAudit ?? seams.audit;
}
