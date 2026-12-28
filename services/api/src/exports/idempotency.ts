import { createHash } from 'node:crypto';
import { IDEMPOTENCY_KEY_PATTERN } from '@neburyx/contracts';
import type { ExportStore, IdempotencyStart } from '../db/exports-repository.js';
import { AppError } from '../errors.js';
import { canonicalJson } from '../gate/cursor/binding.js';
import { REPLAY_AUDIT_ACTION } from '../audit/delivery.js';
import { noteSourceOf } from '../identity/request-sources.js';
import type { SourceModel } from '../mapping/model.js';
import { restrictionOf, type Restriction } from '../mapping/narrow.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { policyAnswer } from '../registry/readable-sources.js';
import { withRefusalNote, type DeniedEvent, type RefusalNote } from '../seams/refusal-note.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { sourceDecisionOf, type DeclaredTypesOf } from '../identity/source-decision.js';

export const IDEMPOTENT_REPLAY_HEADER = 'idempotent-replay';
const CLIENT_ERROR = 400;
const NOT_FOUND = 404;
const SERVER_ERROR = 500;
/** Kept for a call of a person with no decision on the source; no decision has this version. */
const NO_SOURCE_VERSION = 'refused';

/** `undefined` when the header is missing or malformed. */
export function idempotencyKeyOf(header: unknown): string | undefined {
  return typeof header === 'string' && IDEMPOTENCY_KEY_PATTERN.test(header) ? header : undefined;
}

/**
 * A SHA-256 of the method, the concrete path, the query string, the canonical JSON body and the identity of the source the request is about, so the same key with another request is told apart: one made of a source
 * since re-pointed is another request.
 */
export function fingerprintOf(request: { readonly method: string; readonly path: string; readonly query: string; readonly body: unknown; readonly source: string }): string {
  return createHash('sha256').update(`${request.method}\n${request.path}\n${request.query}\n${canonicalJson(request.body ?? null)}\n${request.source}`).digest('hex');
}

/** The identity of a source for the fingerprint of a request; empty for one that is not configured. */
export function replayedSourceOf(sources: readonly Pick<SourceModel, 'id' | 'uri' | 'database'>[], sourceId: string): string {
  const found = sources.find((source) => source.id === sourceId);
  return found === undefined ? '' : identityHashOf(found);
}

/** What a stored success is judged by where the person's access hides a type. */
export interface ReplayedUnder {
  readonly restriction: Restriction;
  readonly policyVersion: string;
}

export interface Answer {
  readonly statusCode: number;
  readonly body: unknown;
  readonly replayed: boolean;
  /** Set by the work of a call whose answer must not be kept for replay: a retry with the key runs again. */
  readonly forget?: boolean;
}

type Decision = Awaited<ReturnType<typeof sourceDecisionOf>>;

interface Deps {
  readonly store: Pick<ExportStore, 'startIdempotent' | 'finishIdempotent' | 'forgetIdempotent'>;
  readonly policy: PolicyProvider;
  readonly declaredTypesOf?: DeclaredTypesOf | undefined;
}

/** A repeated request that is refused: `event` is the one of the refusal it repeats, where the stored answer holds it. */
interface RefusedReplay {
  readonly event: DeniedEvent | undefined;
  readonly sourceConfigured: boolean;
}

interface Call {
  /** The trace of the request: only a `denied` event under it is the answer's own. */
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly key: string;
  readonly fingerprint: string;
  /** Whether the source is still one of the configuration. */
  readonly sourceConfigured: () => Promise<boolean>;
  /** What else the person must still hold for the stored answer, beside the source: false when they have lost it, `unavailable` when the answer cannot be given for a reason that is not their access. */
  readonly stillReadable?: () => Promise<boolean | 'unavailable'>;
  /** Whether the look at the person of this request refused it: what it answers is of that moment, so nothing is kept and a retry runs again. */
  readonly lookRefused?: () => boolean;
  /** The look at the person before the answer of the work is kept: a refusal here keeps no answer. It does not count as the look before release. */
  readonly beforeKeeping?: () => Promise<void>;
  /** The look before release, made once the answer is kept: a change that came while it was being kept is withheld here. */
  readonly beforeRelease?: () => Promise<void>;
  /** What is thrown in place of an error that says something stored: the refusal, for a person who has changed. */
  readonly inPlaceOf?: (error: unknown) => Promise<unknown>;
  /** True where the work stores something a repeat must not make again. */
  readonly commits?: boolean;
  readonly onReplay?: () => Promise<void>;
  /**
   * Whether a stored success may be sent again to a person the source's decision hides a type from: true only when what it holds can be checked and still is all theirs. Absent, it never is. A check the source gave no answer to
   * rejects with the read's own error, so the key is kept for a retry.
   */
  readonly shownUnderRestriction?: (response: unknown, under: ReplayedUnder) => Promise<boolean>;
  readonly onRefused: (refused: RefusedReplay) => void;
}

/** A stored answer says whether it could be kept when it was made; where a type is hidden from the person now, it cannot. */
const keptByNone = (body: unknown): unknown => (typeof body === 'object' && body !== null && 'reusable' in body ? { ...body, reusable: false } : body);

type Replay = Extract<IdempotencyStart, { outcome: 'replay' }>;

async function replayed(call: Call, started: Replay, decision: Decision, policyVersion: string): Promise<Answer> {
  const configured = await call.sourceConfigured();
  // the stored answer holds what was read from the source, so a source lost before it leaves is answered as for a first read
  if (decision.allowed && configured) noteSourceOf(call.principal, call.sourceId, REPLAY_AUDIT_ACTION);
  const record = (event: DeniedEvent | undefined): void => call.onRefused({ event, sourceConfigured: configured });
  const answer = { statusCode: started.statusCode, body: started.response, replayed: true };
  const refusal = started.statusCode >= CLIENT_ERROR;
  // a stored refusal holds no data. Whether it is sent again never depends on whether it was one of access, so a repeat tells the person nothing the first answer did not; that decides only the event
  const asStored = (): Answer => {
    if (started.denied !== undefined) record(started.denied);
    return answer;
  };
  // a source that can no longer be read answers as a first request would, one that is not there; a call that was refused the source from the start is still refused it
  if (!decision.allowed || !configured) {
    const fromTheStart = refusal && started.policyVersion === NO_SOURCE_VERSION && policyVersion === NO_SOURCE_VERSION;
    // a kept body has the trace id of the first call and the key order of the database, so a not-found is made anew: it reads like that of any source that is not there
    if (started.statusCode !== NOT_FOUND) {
      if (fromTheStart) return asStored();
      record(undefined);
    } else if (!fromTheStart || started.denied !== undefined) record(started.denied);
    throw new AppError('NOT_FOUND');
  }
  if (refusal && started.policyVersion === policyVersion) return asStored();
  // a check that records its own refusal is the one writer of it
  const note: RefusalNote = { traceId: call.traceId };
  const recordOnce = (): void => {
    if (note.denied === undefined) record(undefined);
  };
  const still = await withRefusalNote(note, () => call.stillReadable?.() ?? Promise.resolve(true)).catch((error: unknown) => {
    if (error instanceof AppError && error.code === 'ACCESS_DENIED') recordOnce();
    throw error;
  });
  if (still !== true) {
    if (still === false) recordOnce();
    throw new AppError('ACCESS_DENIED');
  }
  if (started.policyVersion !== policyVersion) throw new AppError('CONFLICT');
  // a stored refusal holds no data; a success is judged by what it holds where the person is not shown a whole source
  const restriction = restrictionOf(decision);
  if (restriction !== undefined && !refusal && (await call.shownUnderRestriction?.(started.response, { restriction, policyVersion })) !== true) {
    recordOnce();
    throw new AppError('CONFLICT');
  }
  // a stored answer that holds data of a read leaves only with an event of its own that the store has taken, and a refusal leaves the record in place, so the same key is answered once the store takes events again
  await call.onReplay?.();
  // an answer that held a refusal beside its data records it again
  if (started.denied !== undefined) record(started.denied);
  return restriction === undefined || refusal ? answer : { ...answer, body: keptByNone(answer.body) };
}

/**
 * Runs `work` once per person and key: a repeat with the same request returns the first answer, another request or a call still running is `CONFLICT`, and a repeat after the policy changed `CONFLICT`.
 * A repeat after the person can no longer read the source is `NOT_FOUND`, and after they lost what else the answer needs `ACCESS_DENIED`, each recorded `denied`. A stored refusal is sent again while the policy is the
 * one it was made under, a `NOT_FOUND` for a source that is not there being made anew, and one of access records its event again. A replay hands a stored success out only after `onReplay` has resolved: the event of the delivery. A first call that ended in a server error, or
 * that the look at its person refused, is forgotten, so a retry runs again.
 */
export async function runOnce(
  deps: Deps,
  call: Call,
  work: () => Promise<Answer>,
  describeFailure: (error: unknown) => { readonly statusCode: number; readonly body: unknown } | undefined,
): Promise<Answer> {
  // whatever the policy throws is answered as one fault, so it never chooses the response
  const decision = await policyAnswer(() => sourceDecisionOf(deps.policy, { principal: call.principal, sourceId: call.sourceId }, deps.declaredTypesOf));
  const policyVersion = decision.allowed ? decision.policyVersion : NO_SOURCE_VERSION;
  const started = await deps.store.startIdempotent({ userId: call.principal.id, key: call.key, fingerprint: call.fingerprint, policyVersion });
  if (started.outcome === 'conflict') {
    // a source that is gone or no longer theirs is not there, whatever else the request differs by
    const configured = await call.sourceConfigured();
    if (decision.allowed && configured) throw new AppError('CONFLICT');
    call.onRefused({ event: undefined, sourceConfigured: configured });
    throw new AppError('NOT_FOUND');
  }
  if (started.outcome === 'replay') return replayed(call, started, decision, policyVersion);
  const note: RefusalNote = { traceId: call.traceId };
  // the answer of work that is to be kept
  let made: Answer | undefined;
  try {
    const answer = await withRefusalNote(note, work);
    if (answer.forget === true) await deps.store.forgetIdempotent(call.principal.id, call.key, started.claim).catch(() => undefined);
    else {
      made = answer;
      // looked at inside the write that keeps the answer, so a change while that write waits keeps nothing
      await deps.store.finishIdempotent(call.principal.id, call.key, started.claim, answer.statusCode, answer.body, note.denied, call.beforeKeeping);
      await call.beforeRelease?.();
    }
    return answer;
  } catch (thrown) {
    // asked before anything is kept: an error that says something stored is not kept for a person who has changed
    const error = call.inPlaceOf === undefined ? thrown : await call.inPlaceOf(thrown).catch((unread: unknown) => unread);
    const refused = call.lookRefused?.() === true;
    // what the work stored stays whatever became of the request, so the key keeps an answer for it and a repeat does not do the work again: the one that was made, or the change for a person it was refused
    if (made !== undefined && call.commits === true) {
      const kept = refused ? describeFailure(new AppError('CONFLICT', { reason: 'read-access-changed' })) : made;
      if (kept !== undefined) await deps.store.finishIdempotent(call.principal.id, call.key, started.claim, kept.statusCode, kept.body, note.denied).catch(() => undefined);
      throw error;
    }
    const failure = describeFailure(error);
    if (failure === undefined || failure.statusCode >= SERVER_ERROR || refused) {
      await deps.store.forgetIdempotent(call.principal.id, call.key, started.claim).catch(() => undefined);
      throw error;
    }
    await deps.store.finishIdempotent(call.principal.id, call.key, started.claim, failure.statusCode, failure.body, note.denied).catch(() => undefined);
    throw error;
  }
}
