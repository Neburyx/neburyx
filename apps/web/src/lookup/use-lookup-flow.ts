import type { LookupDestination, LookupPrepareResponse } from '@neburyx/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import { prepareFailure, sendFailure, type PanelState, type Step } from './lookup-flow.js';
import type { DialogRequest } from './lookup-store.js';

interface Options {
  readonly client: ApiClient;
  readonly request: DialogRequest;
  readonly destinations: readonly LookupDestination[];
  /** The dialog is done: the panel of a lookup that left, or nothing. */
  readonly finish: (panel: PanelState | undefined) => void;
  readonly now?: () => number;
}

/**
 * One lookup from the dialog's side: the approval it holds (at most one), the preparation of the chosen destination, the confirmation, and the way out.
 * Every approval that is prepared is either sent, declined or lost by expiry: a preparation that comes back after the dialog has moved on is declined at once.
 */
export function useLookupFlow({ client, request, destinations, finish, now = Date.now }: Options) {
  const [chosenId, setChosenId] = useState(destinations[0]?.id ?? '');
  const [step, setStep] = useState<Step>({ kind: 'preparing' });
  const token = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const sending = useRef<AbortController | undefined>(undefined);
  const gone = useRef(false);
  const chosen = destinations.find((destination) => destination.id === chosenId) ?? destinations[0];

  const decline = useCallback(
    async (approval: string | undefined): Promise<void> => {
      if (approval !== undefined) await client.lookupDeny(approval);
    },
    [client],
  );

  const prepare = useCallback(
    async (destination: LookupDestination): Promise<void> => {
      generation.current += 1;
      const mine = generation.current;
      setStep({ kind: 'preparing' });
      const done = await client.lookupPrepare({ investigationId: request.investigationId, destinationId: destination.id, ref: request.ref, mask: request.mask });
      if (done.ok && (gone.current || mine !== generation.current)) {
        await decline(done.value.approvalToken);
        return;
      }
      if (gone.current || mine !== generation.current) return;
      if (!done.ok) {
        setStep(prepareFailure(done.failure));
        return;
      }
      token.current = done.value.approvalToken;
      setStep({ kind: 'ready', prepared: done.value });
    },
    [client, decline, request],
  );

  useEffect(() => {
    gone.current = false;
    if (chosen !== undefined) void prepare(chosen);
    return () => {
      // a dialog that goes away holds no approval and waits for nothing
      gone.current = true;
      sending.current?.abort();
      const held = token.current;
      token.current = undefined;
      if (held !== undefined) void client.lookupDeny(held);
    };
    // the first preparation only: a later choice prepares through `choose`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = async (id: string): Promise<void> => {
    const next = destinations.find((destination) => destination.id === id);
    if (next === undefined || next.id === chosen?.id || step.kind === 'sending') return;
    const previous = token.current;
    token.current = undefined;
    setChosenId(id);
    generation.current += 1;
    setStep({ kind: 'preparing' });
    await decline(previous);
    await prepare(next);
  };

  const again = async (): Promise<void> => {
    if (chosen === undefined) return;
    const previous = token.current;
    token.current = undefined;
    await decline(previous);
    await prepare(chosen);
  };

  const send = async (): Promise<void> => {
    if (step.kind !== 'ready' || sending.current !== undefined) return;
    const prepared: LookupPrepareResponse = step.prepared;
    const controller = new AbortController();
    sending.current = controller;
    token.current = undefined;
    const confirmedAt = new Date(now()).toISOString();
    setStep({ kind: 'sending', prepared, startedAt: now() });
    const done = await client.lookupSend(prepared.approvalToken, request.mask, controller.signal);
    sending.current = undefined;
    if (gone.current) return;
    const shown = { subject: prepared.subject.label, destination: prepared.destination, confirmedAt, parameterNames: prepared.payload.map((entry) => entry.parameter) };
    if (done.ok) {
      finish({ ...shown, outcome: { kind: 'answer', answer: done.value } });
      return;
    }
    const failed = sendFailure(done.failure, prepared.approvalMinutes);
    if ('panel' in failed) finish({ ...shown, outcome: failed.panel });
    else setStep(failed.step);
  };

  /** Cancel, Escape and the ×: before the confirmation a denial of the approval held; after it, a stop of the wait. */
  const cancel = (): void => {
    if (sending.current !== undefined) {
      sending.current.abort();
      return;
    }
    const held = token.current;
    token.current = undefined;
    gone.current = true;
    generation.current += 1;
    void decline(held);
    finish(undefined);
  };

  return { chosen, step, choose, again, send, cancel, isSending: step.kind === 'sending' };
}
