import { render, type RenderResult } from '@testing-library/react';
import type { LookupDestination, LookupPrepareResponse, LookupSendResponse } from '@neburyx/contracts';
import { vi } from 'vitest';
import type { ApiFailure, ApiResult } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { LookupDialog } from './lookup-dialog.js';
import { found, prepared, REGISTRY } from './lookup-fixtures.js';
import type { PanelState } from './lookup-flow.js';
import type { DialogOpening } from './lookup-store.js';

export const ok = <T,>(value: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, value });
export const fail = (failure: ApiFailure): Promise<ApiResult<never>> => Promise.resolve({ ok: false, failure });
export const server = (code: 'CONFLICT' | 'AUDIT_UNAVAILABLE' | 'INVALID_REQUEST' | 'INTERNAL_ERROR' | 'SOURCE_UNAVAILABLE' | 'NOT_FOUND', message: string, details?: object): ApiFailure =>
  ({ code, message, retryable: false, traceId: 't1', ...(details === undefined ? {} : { details }) }) as ApiFailure;

const REQUEST: DialogOpening = { investigationId: 'inv-1', ref: { entityType: 'Registrant', stableId: 'C-1' }, mask: false, subject: { title: 'Jordan Lee (synthetic)', kind: 'Registrant' }, returnTo: null };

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
      open.delete(token);
      return behaviour.send?.(token, signal) ?? ok(found());
    },
    lookupDeny: async (token) => {
      denials += 1;
      calls.push(`deny:${token}`);
      const done = await (behaviour.deny?.(token, denials) ?? ok({ denied: true as const }));
      if (done.ok) open.delete(token);
      return done;
    },
  });
  return { client, open, calls, most: () => most };
}

export function renderDialog(destinations: readonly LookupDestination[], behaviour: Behaviour = {}, over: { readonly now?: () => number; readonly request?: DialogOpening } = {}): RenderResult & ReturnType<typeof backend> & { readonly finished: ReturnType<typeof vi.fn<(panel: PanelState | undefined) => void>> } {
  const made = backend(destinations, behaviour);
  const finished = vi.fn<(panel: PanelState | undefined) => void>();
  const rendered = render(<LookupDialog client={made.client} request={over.request ?? REQUEST} destinations={destinations} finish={finished} {...(over.now === undefined ? {} : { now: over.now })} />);
  return { ...made, finished, ...rendered };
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
