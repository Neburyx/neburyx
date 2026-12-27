import { createHash } from 'node:crypto';
import { IDEMPOTENCY_KEY_PATTERN } from '@neburyx/contracts';
import type { ExportStore, IdempotencyStart } from '../db/exports-repository.js';
import { AppError } from '../errors.js';
import { canonicalJson } from '../gate/cursor/binding.js';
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

/** A SHA-256 of the method, the concrete path, the query string and the canonical JSON body, so the same key with another request is told apart. */
export function fingerprintOf(request: { readonly method: string; readonly path: string; readonly query: string; readonly body: unknown }): string {
  return createHash('sha256').update(`${request.method}\n${request.path}\n${request.query}\n${canonicalJson(request.body ?? null)}`).digest('hex');
}

export interface Answer {
  readonly statusCode: number;
  readonly body: unknown;
  readonly replayed: boolean;
  /** Set by the work of a call whose answer must not be kept for replay: a retry with the key runs again. */
  readonly forget?: boolean;
}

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
  readonly onReplay?: () => Promise<void>;
  readonly onRefused: (refused: RefusedReplay) => void;
}

type Replay = Extract<IdempotencyStart, { outcome: 'replay' }>;

async function replayed(call: Call, started: Replay, decision: { readonly allowed: boolean }, policyVersion: string): Promise<Answer> {
  const configured = await call.sourceConfigured();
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
  // a stored answer that holds data of a read leaves only with an event of its own that the store has taken, and a refusal leaves the record in place, so the same key is answered once the store takes events again
  await call.onReplay?.();
  // an answer that held a refusal beside its data records it again
  if (started.denied !== undefined) record(started.denied);
  return answer;
}

/**
 * Runs `work` once per person and key: a repeat with the same request returns the first answer, another request or a call still running is `CONFLICT`, and a repeat after the policy changed `CONFLICT`.
 * A repeat after the person can no longer read the source is `NOT_FOUND`, and after they lost what else the answer needs `ACCESS_DENIED`, each recorded `denied`. A stored refusal is sent again while the policy is the
 * one it was made under, a `NOT_FOUND` for a source that is not there being made anew, and one of access records its event again. A replay hands a stored success out only after `onReplay` has resolved: the event of the delivery. A first call that ended in a server error is
 * forgotten, so a retry runs again.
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
  if (started.outcome === 'conflict') throw new AppError('CONFLICT');
  if (started.outcome === 'replay') return replayed(call, started, decision, policyVersion);
  const note: RefusalNote = { traceId: call.traceId };
  try {
    const answer = await withRefusalNote(note, work);
    if (answer.forget === true) await deps.store.forgetIdempotent(call.principal.id, call.key, started.claim).catch(() => undefined);
    else await deps.store.finishIdempotent(call.principal.id, call.key, started.claim, answer.statusCode, answer.body, note.denied);
    return answer;
  } catch (error) {
    const failure = describeFailure(error);
    if (failure === undefined || failure.statusCode >= SERVER_ERROR) {
      await deps.store.forgetIdempotent(call.principal.id, call.key, started.claim).catch(() => undefined);
      throw error;
    }
    await deps.store.finishIdempotent(call.principal.id, call.key, started.claim, failure.statusCode, failure.body, note.denied).catch(() => undefined);
    throw error;
  }
}
