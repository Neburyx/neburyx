import { render, type RenderResult } from '@testing-library/react';
import { ACCESS_DENIED_ENTRIES, CONFLICT_ENTRIES, ERROR_TABLE, errorResponseSchema, INVALID_REQUEST_ENTRIES, SOURCE_UNAVAILABLE_ENTRIES, type LookupDestination, type LookupPrepareResponse, type LookupSendResponse } from '@neburyx/contracts';
import { vi } from 'vitest';
import { isServerFailure, type ApiFailure, type ApiResult } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { createStore } from '../state/store.js';
import { LookupDialog } from './lookup-dialog.js';
import { found, prepared, REGISTRY } from './lookup-fixtures.js';
import type { PanelState } from './lookup-flow.js';
import type { DialogOpening } from './lookup-store.js';
import { contentOf, hold } from '../access/gate.js';
import type { LookupResult } from './lookup-flow.js';

export const ok = <T,>(value: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, value });
export const fail = (failure: ApiFailure): Promise<ApiResult<never>> => Promise.resolve({ ok: false, failure });
export const server = (code: 'CONFLICT' | 'AUDIT_UNAVAILABLE' | 'INVALID_REQUEST' | 'INTERNAL_ERROR' | 'SOURCE_UNAVAILABLE' | 'NOT_FOUND', message: string, details?: object): ApiFailure =>
  ({ code, message, retryable: false, traceId: 't1', ...(details === undefined ? {} : { details }) }) as ApiFailure;

type Refusal =
  | { readonly code: 'CONFLICT'; readonly reason: keyof typeof CONFLICT_ENTRIES; readonly extra?: object }
  | { readonly code: 'INVALID_REQUEST'; readonly reason: keyof typeof INVALID_REQUEST_ENTRIES }
  | { readonly code: 'SOURCE_UNAVAILABLE'; readonly reason: keyof typeof SOURCE_UNAVAILABLE_ENTRIES; readonly extra?: object }
  | { readonly code: 'ACCESS_DENIED'; readonly reason: keyof typeof ACCESS_DENIED_ENTRIES; readonly extra?: object }
  | { readonly code: 'AUDIT_UNAVAILABLE'; readonly sent: boolean; readonly dispatched?: 'no' | 'unknown' | 'yes' };

/** A refusal the way the API sends it: its sentence and retry flag come from the contract's tables and the whole answer must pass the contract's error schema, so a fixture cannot say what the API never does. */
export function refusal(spec: Refusal): ApiFailure {
  const [message, retryable, details] =
    spec.code === 'CONFLICT' ? [CONFLICT_ENTRIES[spec.reason].message, CONFLICT_ENTRIES[spec.reason].retryable, { reason: spec.reason, ...spec.extra }]
    : spec.code === 'INVALID_REQUEST' ? [INVALID_REQUEST_ENTRIES[spec.reason].message, INVALID_REQUEST_ENTRIES[spec.reason].retryable, { reason: spec.reason }]
    : spec.code === 'SOURCE_UNAVAILABLE' ? [SOURCE_UNAVAILABLE_ENTRIES[spec.reason].message, SOURCE_UNAVAILABLE_ENTRIES[spec.reason].retryable, { reason: spec.reason, ...spec.extra }]
    : spec.code === 'ACCESS_DENIED' ? [ACCESS_DENIED_ENTRIES[spec.reason].message, ACCESS_DENIED_ENTRIES[spec.reason].retryable, { reason: spec.reason, ...spec.extra }]
    : [ERROR_TABLE.AUDIT_UNAVAILABLE.message, false, { sent: spec.sent, ...(spec.dispatched === undefined ? {} : { dispatched: spec.dispatched }) }];
  const { error } = errorResponseSchema.parse({ error: { code: spec.code, message, retryable, traceId: 't1', details } });
  return error as ApiFailure;
}

export const REQUEST: DialogOpening = { investigationId: 'inv-1', sourceId: 'a', ref: { entityType: 'Registrant', stableId: 'C-1' }, mask: false, subject: { title: 'Jordan Lee (synthetic)', kind: 'Registrant' }, returnTo: null };

export interface Behaviour {
  readonly prepare?: (destination: LookupDestination, count: number) => Promise<ApiResult<LookupPrepareResponse>>;
  readonly deny?: (token: string, count: number) => Promise<ApiResult<{ denied: true }>>;
  readonly send?: (token: string, signal: AbortSignal | undefined) => Promise<ApiResult<LookupSendResponse>>;
}

/** A backend that remembers every approval it gave: the ones still open, the most that were open together, and the calls made. */
export function backend(destinations: readonly LookupDestination[], behaviour: Behaviour = {}) {
  const open = new Set<string>();
  const calls: string[] = [];
  let prepares = 0;
  let denials = 0;
  let most = 0;
  const client = fakeClient({
    lookupPrepare: async (body) => {
      const destination = destinations.find((candidate) => candidate.id === body.destinationId) ?? REGISTRY;
      prepares += 1;
      calls.push(`prepare:${destination.id}`);
      const done = await (behaviour.prepare?.(destination, prepares) ?? ok(prepared(destination, `${prepares}`)));
      if (done.ok) {
        open.add(done.value.approvalToken);
        most = Math.max(most, open.size);
      }
      return done;
    },
    lookupSend: async (token, _mask, signal) => {
      calls.push(`send:${token}`);
      const done = await (behaviour.send?.(token, signal) ?? ok(found()));
      // the server uses an approval up only once it claims it: an answer, an audit failure or "used"; a refusal before that, an abort and a transport failure leave it open
      const reason = done.ok ? undefined : isServerFailure(done.failure) ? (done.failure.details?.reason ?? done.failure.code) : undefined;
      if (done.ok || reason === 'lookup-approval-used' || reason === 'AUDIT_UNAVAILABLE') open.delete(token);
      return done;
    },
    lookupDeny: async (token) => {
      denials += 1;
      calls.push(`deny:${token}`);
      const done = await (behaviour.deny?.(token, denials) ?? (open.has(token) ? ok({ denied: true as const }) : fail(server('CONFLICT', 'used', { reason: 'lookup-approval-used' }))));
      if (done.ok) open.delete(token);
      return done;
    },
  });
  return { client, open, calls, most: () => most };
}

export function renderDialog(destinations: readonly LookupDestination[], behaviour: Behaviour = {}, over: { readonly now?: () => number; readonly request?: DialogOpening } = {}): RenderResult & ReturnType<typeof backend> & { readonly finished: ReturnType<typeof vi.fn<(panel: PanelState | undefined) => void>> } {
  const made = backend(destinations, behaviour);
  const finished = vi.fn<(panel: PanelState | undefined) => void>();
  const rendered = render(<LookupDialog client={made.client} access={accessOf()} request={over.request ?? REQUEST} destinations={destinations} finish={finished} {...(over.now === undefined ? {} : { now: over.now })} />);
  return { ...made, finished, ...rendered };
}

/** A person's right to look up, which a test can take away. */
export function accessOf(allowed = true) {
  return { allowed: createStore(allowed), reread: vi.fn<() => void>() };
}

export const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** A send that waits for the answer until the person stops waiting, as a request that is aborted ends. */
export const hangs: NonNullable<Behaviour['send']> = (_token, signal) =>
  new Promise((resolve) => signal?.addEventListener('abort', () => resolve({ ok: false, failure: { code: 'ABORTED' } })));

/** A result as the panel is given it, held as one that just arrived. */
export const panelOf = (result: LookupResult, returnTo?: HTMLElement): PanelState => ({ kind: result.outcome.kind, ...(returnTo === undefined ? {} : { returnTo }), held: hold({ sourceId: 'a', under: undefined }, result, { fresh: true }) });

/** What a panel holds; nothing once it was dropped. */
export const resultOf = (panel: PanelState | undefined): LookupResult | undefined => (panel === undefined ? undefined : contentOf(panel.held));
