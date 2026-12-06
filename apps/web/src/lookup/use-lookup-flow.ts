import type { LookupDestination, LookupPrepareResponse } from '@neburyx/contracts';
import { useEffect, useRef, useState } from 'react';
import { isServerFailure, type ApiClient } from '../api/client.js';
import { prepareFailure, sendFailure, type PanelState, type Step } from './lookup-flow.js';
import type { DialogOpening } from './lookup-store.js';

interface Options {
  readonly client: ApiClient;
  readonly request: DialogOpening;
  readonly destinations: readonly LookupDestination[];
  /** The dialog is done: the panel of a lookup that left, or nothing. */
  readonly finish: (panel: PanelState | undefined) => void;
  readonly now?: () => number;
}

/**
 * One lookup from the dialog's side. Every approval the server gives is tracked until it is known to be used up: sent, declined, or refused as used. Preparations run one at a time, so at most one is open,
 * and the newest choice is the only one that is shown. A denial that fails leaves the approval tracked, so the next retirement tries it again.
 */
export function useLookupFlow({ client, request, destinations, finish, now = Date.now }: Options) {
  const [chosenId, setChosenId] = useState(destinations[0]?.id ?? '');
  const [step, setStep] = useState<Step>({ kind: 'preparing' });
  const held = useRef(new Set<string>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const generation = useRef(0);
  const sending = useRef<AbortController | undefined>(undefined);
  const gone = useRef(false);
  const chosen = destinations.find((destination) => destination.id === chosenId) ?? destinations[0];

  const retire = async (): Promise<boolean> => {
    for (const approval of [...held.current]) {
      const denied = await client.lookupDeny(approval);
      if (denied.ok || (isServerFailure(denied.failure) && denied.failure.details?.reason === 'lookup-approval-used')) held.current.delete(approval);
    }
    return held.current.size === 0;
  };

  const prepare = async (destination: LookupDestination, mine: number): Promise<void> => {
    if (mine !== generation.current || gone.current) return;
    if (!(await retire())) {
      if (mine === generation.current && !gone.current) setStep({ kind: 'prepare-failed' });
      return;
    }
    if (mine !== generation.current || gone.current) return;
    const done = await client.lookupPrepare({ investigationId: request.investigationId, destinationId: destination.id, ref: request.ref, mask: request.mask });
    if (done.ok) held.current.add(done.value.approvalToken);
    if (mine !== generation.current || gone.current) {
      await retire();
      return;
    }
    setStep(done.ok ? { kind: 'ready', prepared: done.value } : prepareFailure(done.failure));
  };

  const start = (destination: LookupDestination): void => {
    generation.current += 1;
    const mine = generation.current;
    setStep({ kind: 'preparing' });
    queue.current = queue.current.then(() => prepare(destination, mine));
  };

  useEffect(() => {
    gone.current = false;
    if (chosen !== undefined) start(chosen);
    return () => {
      gone.current = true;
      generation.current += 1;
      sending.current?.abort();
      queue.current = queue.current.then(() => void retire());
    };
    // the first preparation only: a later choice prepares through `choose`
  }, []);

  const choose = (id: string): void => {
    const next = destinations.find((destination) => destination.id === id);
    if (next === undefined || next.id === chosen?.id || step.kind === 'sending') return;
    setChosenId(id);
    start(next);
  };

  const again = (): void => {
    if (chosen !== undefined) start(chosen);
  };

  const send = async (): Promise<void> => {
    if (step.kind !== 'ready' || sending.current !== undefined) return;
    const prepared: LookupPrepareResponse = step.prepared;
    const controller = new AbortController();
    sending.current = controller;
    const confirmedAt = new Date(now()).toISOString();
    setStep({ kind: 'sending', prepared, startedAt: now() });
    const done = await client.lookupSend(prepared.approvalToken, request.mask, controller.signal);
    sending.current = undefined;
    if (done.ok) held.current.delete(prepared.approvalToken);
    if (gone.current) return;
    const shown = { subject: prepared.subject.label, destination: prepared.destination, confirmedAt, parameterNames: prepared.payload.map((entry) => entry.parameter) };
    if (done.ok) {
      finish({ ...shown, outcome: { kind: 'answer', answer: done.value } });
      return;
    }
    const failed = sendFailure(done.failure, prepared.approvalMinutes);
    // a refusal that came before the server used the approval up leaves it tracked, so Prepare again and Close retire it
    if ('panel' in failed || failed.step.kind === 'used' || failed.step.kind === 'not-recorded') held.current.delete(prepared.approvalToken);
    if ('panel' in failed) finish({ ...shown, outcome: failed.panel });
    else setStep(failed.step);
  };

  /** Cancel, Escape and the ×: before the confirmation a denial of the approval held; after it, a stop of the wait. */
  const cancel = (): void => {
    if (sending.current !== undefined) {
      sending.current.abort();
      return;
    }
    gone.current = true;
    generation.current += 1;
    queue.current = queue.current.then(() => void retire());
    finish(undefined);
  };

  return { chosen, step, choose, again, send, cancel, isSending: step.kind === 'sending' };
}
