import type { AccessDeniedReason, AuditEvent, PrincipalResolver } from '@neburyx/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { IDEMPOTENT_REPLAY_HEADER } from '../exports/idempotency.js';
import { noteWithheld } from '../audit/delivery.js';
import { AppError, detailsOf } from '../errors.js';
import type { AuditSink, PolicyProvider, Principal } from '../seams/seams.js';
import { unchangedPerson, type PersonNow } from '../seams/work-person.js';
import { resolvedPrincipalOf } from './request-principal.js';
import { sourcesOf } from './request-sources.js';
import { sourceDecisionOf, type DeclaredTypesOf } from './source-decision.js';

/** What a caller puts on the event of an answer it withholds, in place of the route. */
type WithheldAs = Partial<Pick<AuditEvent, 'resourceType' | 'resourceRef' | 'sourceId' | 'investigationId'>>;

/**
 * Reads the person of a request again, so that nothing is released, kept or sent for access they no longer have. With no one to read again, every member answers as if nothing changed. A person who cannot be read rejects
 * with the fault of that read, at that look and every later one of the request, and a refusal stands for the rest of the request.
 */
export interface RequestRelease {
  /** Whether there is a person to read again for this request. */
  applies(): boolean;
  /**
   * The answer has left by a way the release check does not see, as a stream does. A later look of the request still refuses what it is asked for, and records nothing: the person was given their answer, so nothing
   * they asked for was refused them.
   */
  answered(): void;
  /** Reads the person once more, refusing as a request of the person would be answered now, or as the route answers changed access, with its event. */
  confirm(withheld?: WithheldAs): Promise<void>;
  /** `confirm`, taken as the look before release: the answer of the request is not checked again. Only where nothing is read or built after it. */
  confirmForRelease(withheld?: WithheldAs): Promise<void>;
  /** Whether the person is unchanged, taken as the look before release, for a route that records and answers the refusal itself. One who can no longer act is refused here. */
  unchangedForRelease(): Promise<boolean>;
  /** The request answers a changed role or changed grants with this reason in place of `read-access-changed`. */
  answersChanged(reason: 'pack-binding-changed'): void;
  /** The request answers changed access as `ACCESS_DENIED`, a lost source included; `sourceId` is the source its event names. */
  answersDenied(reason: AccessDeniedReason | undefined, sourceId?: string): void;
  /**
   * For the answer to a change the person made to their own access, which says nothing of any source: it is released where the person, read again, is still active and an Administrator. Otherwise it is refused, a demoted
   * person as `ACCESS_DENIED`.
   */
  releaseOwnChange(): Promise<void>;
  /** For the answer to a change the person made that ended their own sessions, which holds only what they sent it: released without another look, as they can no longer be read. */
  releaseOwnEnd(): void;
  /** The action the refusal of a lost source is recorded under, in place of the one of the request's first read. */
  actsAs(action: string): void;
  /** Whether a look of this request has refused it. */
  refused(): boolean;
  /** What to answer in place of an error: the error itself, or, where it names something stored and the person has changed, the refusal of the look. */
  refusedInPlaceOf(error: unknown): Promise<unknown>;
}

export interface ReleaseCheck {
  of(request: FastifyRequest): RequestRelease;
}

interface Deps {
  /** The person of a request as they are now; absent where the person of a request cannot be read again. */
  readonly again: ((request: FastifyRequest) => Promise<Principal | undefined>) | undefined;
  readonly policy: PolicyProvider;
  readonly declaredTypesOf?: DeclaredTypesOf | undefined;
  /** The queued writer, for an answer that is withheld. */
  readonly audit: AuditSink;
  /** The writer that stores an event before it returns, for a refusal that answers as something that is not there. */
  readonly durableAudit: AuditSink;
}

interface State {
  readonly person: PersonNow;
  /** The person as last read: `undefined` once they can no longer act. */
  now: Principal | undefined;
  /** Whether the last read found nobody: signed out or disabled. */
  gone: boolean;
  /** What a read of the person failed with: nothing is known of them since, which is not a change of their access. */
  fault?: { readonly error: unknown };
  released: boolean;
  changedAs?: 'pack-binding-changed';
  denied?: { readonly reason: AccessDeniedReason | undefined; readonly sourceId: string | undefined };
  action?: string;
  refusal?: Promise<AppError>;
}

/** Headers that would say something of an answer that is not released. */
const HEADERS_OF_AN_ANSWER = ['content-disposition', 'location', 'etag', 'idempotent-replay'];
/** Details of an error that say something stored or read, so that the error is released like an answer. */
const DETAILS_OF_WHAT_IS_STORED = ['runId', 'savedAt', 'status', 'sourceState', 'retained', 'requested', 'property'];

const saysWhatIsStored = (details: unknown): boolean => typeof details === 'object' && details !== null && DETAILS_OF_WHAT_IS_STORED.some((key) => key in details);

/** Whether an error being sent is a stored one given again that says something stored, which is released like an answer. */
function repeatsWhatIsStored(reply: FastifyReply, payload: unknown): boolean {
  if (!reply.hasHeader(IDEMPOTENT_REPLAY_HEADER) || typeof payload !== 'string') return false;
  return saysWhatIsStored((JSON.parse(payload) as { readonly error?: { readonly details?: unknown } }).error?.details);
}

export function createReleaseCheck(app: FastifyInstance, deps: Deps): ReleaseCheck {
  const states = new WeakMap<FastifyRequest, State>();

  function stateOf(request: FastifyRequest): State | undefined {
    const held = states.get(request);
    if (held !== undefined) return held;
    const principal = resolvedPrincipalOf(request);
    const read = deps.again;
    if (principal === undefined || read === undefined) return undefined;
    const person = unchangedPerson(principal, async (id) => {
      const now = await read(request).catch((error: unknown) => {
        state.fault = { error };
        throw error;
      });
      // another person under what the request arrived with is as good as nobody
      state.now = now?.id === id ? now : undefined;
      state.gone = state.now === undefined;
      return state.now;
    });
    const state: State = { person, now: undefined, gone: false, released: false };
    states.set(request, state);
    return state;
  }

  async function unchanged(request: FastifyRequest): Promise<boolean> {
    const state = stateOf(request);
    if (state?.fault !== undefined) throw state.fault.error;
    try {
      await state?.person();
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === 'ACCESS_DENIED') return false;
      throw error;
    }
  }

  async function lostSourceOf(now: Principal, sources: ReadonlyMap<string, string>): Promise<readonly [string, string] | undefined> {
    for (const [sourceId, action] of sources) {
      const decision = await sourceDecisionOf(deps.policy, { principal: now, sourceId }, deps.declaredTypesOf);
      // a policy that could not answer has not refused the source
      if (!decision.allowed && decision.reason !== 'policy-unavailable') return [sourceId, action];
    }
    return undefined;
  }

  /** How the request answers its changed access, with the one event of that answer. With `record` false there is no answer left to give, and no event. */
  async function refusalOf(request: FastifyRequest, state: State, withheld: WithheldAs | undefined, record: boolean): Promise<AppError> {
    const principal = resolvedPrincipalOf(request);
    if (principal === undefined) throw new Error('a refused request has no person');
    const who = { actorId: principal.id, actorRole: principal.role, traceId: request.id };
    const sources = sourcesOf(principal);
    const [only] = sources.size === 1 ? sources.keys() : [];
    const named = state.denied?.sourceId ?? only;
    const withhold = async (): Promise<void> => {
      if (record) await noteWithheld(deps.audit, { ...who, ...(named === undefined ? {} : { sourceId: named }), resourceType: request.routeOptions.url ?? '', ...withheld }, request.log);
    };
    if (state.gone) {
      await withhold();
      return new AppError('UNAUTHENTICATED');
    }
    if (state.denied !== undefined) {
      await withhold();
      return new AppError('ACCESS_DENIED', state.denied.reason === undefined ? undefined : { reason: state.denied.reason });
    }
    const lost = state.now === undefined ? undefined : await lostSourceOf(state.now, sources);
    if (lost === undefined) {
      await withhold();
      return new AppError('CONFLICT', { reason: state.changedAs ?? 'read-access-changed' });
    }
    const [sourceId, action] = lost;
    if (!record) return new AppError('NOT_FOUND');
    const event: AuditEvent = { ...who, action: state.action ?? action, result: 'denied', sourceId };
    // a refusal keeps its answer whatever becomes of its event: the queued writer takes what the store would not
    await deps.durableAudit
      .record(event)
      .catch(() => deps.audit.record(event))
      .catch(() => request.log.warn({ event: 'identity.refusal_not_recorded', traceId: request.id }, 'the event of a refusal could not be written'));
    return new AppError('NOT_FOUND');
  }

  /** `forRelease`: the look is the one that decides an answer which was looked at once already and has not left yet. */
  async function confirm(request: FastifyRequest, withheld?: WithheldAs, forRelease = false): Promise<void> {
    if (await unchanged(request)) return;
    const state = stateOf(request);
    if (state === undefined) return;
    state.refusal ??= refusalOf(request, state, withheld, forRelease || !state.released);
    throw await state.refusal;
  }

  function of(request: FastifyRequest): RequestRelease {
    const taken = (): void => {
      const state = stateOf(request);
      if (state !== undefined) state.released = true;
    };
    return {
      applies: () => stateOf(request) !== undefined,
      answered: taken,
      confirm: (withheld) => confirm(request, withheld),
      async confirmForRelease(withheld) {
        await confirm(request, withheld, true);
        taken();
      },
      async unchangedForRelease() {
        const same = await unchanged(request);
        if (!same && states.get(request)?.gone === true) await confirm(request, undefined, true);
        taken();
        return same;
      },
      answersChanged(reason) {
        const state = stateOf(request);
        if (state !== undefined) state.changedAs = reason;
      },
      answersDenied(reason, sourceId) {
        const state = stateOf(request);
        if (state !== undefined) state.denied = { reason, sourceId };
      },
      releaseOwnEnd() {
        const state = stateOf(request);
        if (state !== undefined) state.released = true;
      },
      async releaseOwnChange() {
        const state = stateOf(request);
        if (state === undefined) return;
        const now = await deps.again?.(request);
        if (now !== undefined && now.id === resolvedPrincipalOf(request)?.id && now.role === 'administrator') {
          state.released = true;
          return;
        }
        state.denied = { reason: undefined, sourceId: undefined };
        await confirm(request, undefined, true);
        taken();
      },
      actsAs(action) {
        const state = stateOf(request);
        if (state !== undefined) state.action = action;
      },
      refused: () => states.get(request)?.refusal !== undefined,
      async refusedInPlaceOf(error) {
        if (!saysWhatIsStored(detailsOf(error))) return error;
        return confirm(request).then(
          () => error,
          (refusal: unknown) => refusal,
        );
      },
    };
  }

  app.addHook('onSend', async (request, reply, payload) => {
    // no answer of a sign-in route releases anything that was read, and an error does only where it is a stored one that says something stored
    if (request.routeOptions.config.signIn === true || states.get(request)?.released === true) return payload;
    if (reply.statusCode < 400 || repeatsWhatIsStored(reply, payload)) {
      try {
        await confirm(request);
      } catch (error) {
        for (const name of HEADERS_OF_AN_ANSWER) reply.removeHeader(name);
        throw error;
      }
    }
    // the payload leaves here: what still looks for this request only decides what is kept
    const state = stateOf(request);
    if (state !== undefined) state.released = true;
    return payload;
  });

  return { of };
}
