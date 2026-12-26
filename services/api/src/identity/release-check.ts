import type { AccessDeniedReason, AuditEvent, PrincipalResolver } from '@neburyx/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { noteWithheld } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { AuditSink, PolicyProvider, Principal } from '../seams/seams.js';
import { unchangedPerson, type PersonNow } from '../seams/work-person.js';
import { resolvedPrincipalOf } from './request-principal.js';
import { sourcesOf } from './request-sources.js';
import { sourceDecisionOf, type DeclaredTypesOf } from './source-decision.js';

/** What a caller puts on the event of an answer it withholds, in place of the route. */
type WithheldAs = Partial<Pick<AuditEvent, 'resourceType' | 'resourceRef' | 'sourceId' | 'investigationId'>>;

/**
 * Reads the person of a request again, so that nothing is released, kept or sent for access they no longer have. With no one to read again, every member answers as if nothing changed. A person who cannot be read rejects,
 * and a refusal stands for the rest of the request.
 */
export interface RequestRelease {
  /** Whether there is a person to read again for this request. */
  applies(): boolean;
  /** Reads the person once more, refusing as the route answers changed access, with its event. */
  confirm(withheld?: WithheldAs): Promise<void>;
  /** `confirm`, taken as the look before release: the answer of the request is not checked again. */
  confirmForRelease(withheld?: WithheldAs): Promise<void>;
  /** Whether the person is unchanged, taken as the look before release, for a route that records and answers the refusal itself. */
  unchangedForRelease(): Promise<boolean>;
  /** The request answers changed access as `ACCESS_DENIED`, a lost source included; `sourceId` is the source its event names. */
  answersDenied(reason: AccessDeniedReason | undefined, sourceId?: string): void;
  /** The action the refusal of a lost source is recorded under, in place of the one of the request's first read. */
  actsAs(action: string): void;
  /** Whether a look of this request has refused it. */
  refused(): boolean;
}

export interface ReleaseCheck {
  of(request: FastifyRequest): RequestRelease;
}

interface Deps {
  /** The person as they are now; absent where the person of a request cannot be read again. */
  readonly current: PrincipalResolver['current'];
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
  released: boolean;
  denied?: { readonly reason: AccessDeniedReason | undefined; readonly sourceId: string | undefined };
  action?: string;
  refusal?: Promise<AppError>;
}

/** Headers that would say something of an answer that is not released. */
const HEADERS_OF_AN_ANSWER = ['content-disposition', 'location', 'etag', 'idempotent-replay'];

export function createReleaseCheck(app: FastifyInstance, deps: Deps): ReleaseCheck {
  const states = new WeakMap<FastifyRequest, State>();

  function stateOf(request: FastifyRequest): State | undefined {
    const held = states.get(request);
    if (held !== undefined) return held;
    const principal = resolvedPrincipalOf(request);
    const read = deps.current;
    if (principal === undefined || read === undefined) return undefined;
    const state: State = { person: unchangedPerson(principal, async (id) => (state.now = await read(id))), now: undefined, released: false };
    states.set(request, state);
    return state;
  }

  async function unchanged(request: FastifyRequest): Promise<boolean> {
    try {
      await stateOf(request)?.person();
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

  /** How the request answers its changed access, with the one event of that answer. */
  async function refusalOf(request: FastifyRequest, state: State, withheld: WithheldAs | undefined): Promise<AppError> {
    const principal = resolvedPrincipalOf(request);
    if (principal === undefined) throw new Error('a refused request has no person');
    const who = { actorId: principal.id, actorRole: principal.role, traceId: request.id };
    const sources = sourcesOf(principal);
    const [only] = sources.size === 1 ? sources.keys() : [];
    const named = state.denied?.sourceId ?? only;
    const withhold = (): Promise<void> => noteWithheld(deps.audit, { ...who, ...(named === undefined ? {} : { sourceId: named }), resourceType: request.routeOptions.url ?? '', ...withheld }, request.log);
    if (state.denied !== undefined) {
      await withhold();
      return new AppError('ACCESS_DENIED', state.denied.reason === undefined ? undefined : { reason: state.denied.reason });
    }
    const lost = state.now === undefined ? undefined : await lostSourceOf(state.now, sources);
    if (lost === undefined) {
      await withhold();
      return new AppError('CONFLICT', { reason: 'read-access-changed' });
    }
    const [sourceId, action] = lost;
    await deps.durableAudit.record({ ...who, action: state.action ?? action, result: 'denied', sourceId }).catch(() => {
      request.log.warn({ event: 'identity.refusal_not_recorded', traceId: request.id }, 'the event of a refusal could not be written');
      throw new AppError('AUDIT_UNAVAILABLE');
    });
    return new AppError('NOT_FOUND');
  }

  async function confirm(request: FastifyRequest, withheld?: WithheldAs): Promise<void> {
    if (await unchanged(request)) return;
    const state = stateOf(request);
    if (state === undefined) return;
    state.refusal ??= refusalOf(request, state, withheld);
    throw await state.refusal;
  }

  function of(request: FastifyRequest): RequestRelease {
    const taken = (): void => {
      const state = stateOf(request);
      if (state !== undefined) state.released = true;
    };
    return {
      applies: () => stateOf(request) !== undefined,
      confirm: (withheld) => confirm(request, withheld),
      async confirmForRelease(withheld) {
        await confirm(request, withheld);
        taken();
      },
      async unchangedForRelease() {
        const same = await unchanged(request);
        taken();
        return same;
      },
      answersDenied(reason, sourceId) {
        const state = stateOf(request);
        if (state !== undefined) state.denied = { reason, sourceId };
      },
      actsAs(action) {
        const state = stateOf(request);
        if (state !== undefined) state.action = action;
      },
      refused: () => states.get(request)?.refusal !== undefined,
    };
  }

  app.addHook('onSend', async (request, reply, payload) => {
    // an error releases nothing that was read, and no answer of a sign-in route does
    if (reply.statusCode >= 400 || request.routeOptions.config.signIn === true || states.get(request)?.released === true) return payload;
    try {
      await confirm(request);
    } catch (error) {
      for (const name of HEADERS_OF_AN_ANSWER) reply.removeHeader(name);
      throw error;
    }
    return payload;
  });

  return { of };
}
