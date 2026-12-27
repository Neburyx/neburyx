import type { LookupDestination, LookupPrepareResponse } from '@neburyx/contracts';
import { useEffect, useRef, useState } from 'react';
import { heldAccessOf } from '../access/held-access.js';
import { holdResult, preparedOf, prepareLookup, sendLookup, usePrepared } from '../access/lookup-held.js';
import { isServerFailure, type ApiClient } from '../api/client.js';
import { useClientStateWhenProvided } from '../state/context.js';
import type { LookupAccess } from './lookup-access.js';
import { prepareFailure, sendFailure, type PanelOutcome, type PanelState, type Step } from './lookup-flow.js';
import type { DialogOpening } from './lookup-store.js';

interface Options {
  readonly client: ApiClient;
  readonly request: DialogOpening;
  readonly destinations: readonly LookupDestination[];
  readonly access: LookupAccess;
  /** The dialog is done: the panel of a lookup that left, or nothing. */
  readonly finish: (panel: PanelState | undefined) => void;
  readonly now?: () => number;
}

interface Ledger {
  /** The approvals the server gave that are not known to be used up. */
  readonly held: Set<string>;
  /** The one line of work that prepares and declines: nothing else touches an approval. */
  queue: Promise<void>;
}

/** What the server says of an approval that can never be sent again: used up, expired or not one it can open (a changed signing key). A transient failure is none of these, and the approval stays tracked. */
const UNUSABLE: ReadonlySet<string> = new Set(['lookup-approval-used', 'lookup-approval-expired', 'lookup-approval-invalid']);

const LEDGERS = new WeakMap<ApiClient, Ledger>();

/** Kept per client, not per dialog, so an approval a closed dialog could not decline is still declined by the next one. */
const ledgerOf = (client: ApiClient): Ledger => {
  const known = LEDGERS.get(client);
  if (known !== undefined) return known;
  const made: Ledger = { held: new Set(), queue: Promise.resolve() };
  LEDGERS.set(client, made);
  return made;
};

/**
 * One lookup from the dialog's side. Every approval the server gives is tracked until it is known to be used up: sent, declined, or refused as used. Preparations run one at a time, so at most one is open,
 * and the newest choice is the only one that is shown. A denial that fails leaves the approval tracked, so the next retirement tries it again.
 */
export function useLookupFlow({ client, request, destinations, access, finish, now = Date.now }: Options) {
  const [chosenId, setChosenId] = useState(destinations[0]?.id ?? '');
  const [step, setStep] = useState<Step>({ kind: 'preparing' });
  const ledger = ledgerOf(client);
  const { held } = ledger;
  const generation = useRef(0);
  const sending = useRef<AbortController | undefined>(undefined);
  const gone = useRef(false);
  /** A send whose approval the server may still be using: ending the dialog never declines it, the next preparation does. */
  const maybeUsed = useRef(false);
  /** Once the role stopped allowing lookups this one is over: a role given back does not bring its material back. */
  const lost = useRef(false);
  const [isLost, setLost] = useState(false);
  const state = useClientStateWhenProvided();
  const display = usePrepared(state, client, step.kind === 'ready' || step.kind === 'sending' ? step.held : undefined);
  /** The send could not be checked as it was pressed: it did not leave, and what was prepared is kept. */
  const [unsent, setUnsent] = useState(false);
  const chosen = destinations.find((destination) => destination.id === chosenId) ?? destinations[0];

  const enqueue = (task: () => Promise<unknown>): void => {
    ledger.queue = ledger.queue.then(task).then(() => undefined);
  };

  const retire = async (): Promise<boolean> => {
    for (const approval of [...held]) {
      const denied = await client.lookupDeny(approval);
      if (denied.ok || (isServerFailure(denied.failure) && UNUSABLE.has(denied.failure.details?.reason ?? ''))) held.delete(approval);
    }
    return held.size === 0;
  };

  const prepare = async (destination: LookupDestination, mine: number): Promise<void> => {
    if (mine !== generation.current || gone.current || lost.current) return;
    if (!(await retire())) {
      if (mine === generation.current && !gone.current) setStep({ kind: 'prepare-failed' });
      return;
    }
    if (mine !== generation.current || gone.current || lost.current) return;
    const named = { refs: { entities: [{ sourceId: request.sourceId, ...request.ref }], edges: [], aggregates: [], derived: [] }, mask: request.mask };
    const done = await prepareLookup(state, client, { investigationId: request.investigationId, destinationId: destination.id, ref: request.ref, mask: request.mask }, named, request.sourceId);
    if (done.approvalToken !== undefined) held.add(done.approvalToken);
    if (mine !== generation.current || gone.current) {
      await retire();
      return;
    }
    setUnsent(false);
    setStep(done.ok ? { kind: 'ready', held: done.held } : 'cleared' in done ? { kind: 'cleared', why: done.cleared } : prepareFailure(done.failure));
    if (!done.ok && 'cleared' in done) await retire();
  };

  const start = (destination: LookupDestination): void => {
    if (lost.current) return;
    generation.current += 1;
    const mine = generation.current;
    setStep({ kind: 'preparing' });
    enqueue(() => prepare(destination, mine));
  };

  /** The one way a dialog ends. A request in flight is only stopped, never declined: the server may be using the approval, and what it leaves open the next dialog declines. */
  const dispose = (): void => {
    if (gone.current) return;
    gone.current = true;
    generation.current += 1;
    if (sending.current !== undefined) sending.current.abort();
    else if (!maybeUsed.current) enqueue(retire);
  };

  useEffect(() => {
    gone.current = false;
    if (chosen !== undefined) start(chosen);
    return dispose;
    // the first preparation only: a later choice prepares through `choose`
  }, []);

  useEffect(() => {
    const check = (): void => {
      if (access.allowed.getState() || lost.current) return;
      lost.current = true;
      setLost(true);
    };
    check();
    return access.allowed.subscribe(check);
  }, [access]);

  // nothing more is prepared once the role no longer allows it; a request in flight is left to answer, which says whether it was sent
  useEffect(() => {
    if (!isLost || sending.current !== undefined || step.kind === 'not-allowed') return;
    generation.current += 1;
    setStep({ kind: 'not-allowed' });
  }, [isLost, step.kind]);

  // what was prepared is declined at once, which every role may do
  useEffect(() => {
    if (step.kind !== 'not-allowed') return;
    enqueue(retire);
    // the server refused what the record still allows: reading it again locks the menu
    if (access.allowed.getState()) access.reread();
  }, [step.kind]);

  // what was prepared under other access is dropped and declined; a send on its way is left to answer and its answer is not kept
  useEffect(() => {
    if (display.why === undefined || display.why === 'checking' || display.why === 'unchecked') return;
    generation.current += 1;
    if (sending.current === undefined) enqueue(retire);
    setStep({ kind: 'cleared', why: display.why });
  }, [display.why]);

  const choose = (id: string): void => {
    const next = destinations.find((destination) => destination.id === id);
    if (next === undefined || next.id === chosen?.id || step.kind === 'sending' || lost.current) return;
    setChosenId(id);
    start(next);
  };

  const again = (): void => {
    if (chosen !== undefined) start(chosen);
  };

  const send = async (): Promise<void> => {
    // the latch is read here, not only the rendered step: the role can change before the dialog is drawn again
    if (step.kind !== 'ready' || sending.current !== undefined || lost.current) return;
    if (display.content === undefined) return;
    const holding = step.held;
    const mine = generation.current;
    const controller = new AbortController();
    sending.current = controller;
    setUnsent(false);
    let left: LookupPrepareResponse | undefined;
    let confirmedAt = '';
    const sent = await sendLookup(state, client, holding, {
      mask: request.mask,
      sourceId: request.sourceId,
      signal: controller.signal,
      leaving: (prepared) => {
        if (gone.current || mine !== generation.current || lost.current || controller.signal.aborted) return false;
        left = prepared;
        maybeUsed.current = true;
        confirmedAt = new Date(now()).toISOString();
        setStep({ kind: 'sending', held: holding, startedAt: now() });
        return true;
      },
    });
    const done = sent.done && left !== undefined ? await sent.value : undefined;
    if (sending.current === controller) sending.current = undefined;
    if (done === undefined || left === undefined) {
      // nothing left: a change of access clears the preparation, and one that cannot be read keeps it
      if (sent.done || gone.current || mine !== generation.current) return;
      if (sent.withheld === 'unchecked') setUnsent(true);
      else {
        generation.current += 1;
        enqueue(retire);
        setStep({ kind: 'cleared', why: sent.withheld });
      }
      return;
    }
    const prepared = left;
    if (done.ok) {
      held.delete(prepared.approvalToken);
      maybeUsed.current = false;
    }
    if (gone.current || mine !== generation.current) return;
    if (preparedOf(holding) === undefined) return;
    const failed = done.ok ? undefined : sendFailure(done.failure, prepared.approvalMinutes);
    if (failed !== undefined) {
      // only these say the server used the approval up; any other refusal, an unknown answer and an abort leave it tracked, and the next preparation or a Close declines it
      const usedUp = ('panel' in failed && (failed.panel.kind === 'unconfirmed' || failed.panel.kind === 'withheld')) || ('step' in failed && failed.step.kind === 'used');
      if (usedUp) held.delete(prepared.approvalToken);
      // a refusal the server made before it claimed the approval is definite, so the approval may be declined; an abort or an answer that is not known leaves it to the next preparation
      maybeUsed.current = 'panel' in failed && (failed.panel.kind === 'cancelled-unknown' || failed.panel.kind === 'no-answer');
      if ('step' in failed) {
        setStep(lost.current ? { kind: 'not-allowed' } : failed.step);
        // the server also answers "changed" to a send whose role changed under it
        if (failed.step.kind === 'changed') access.reread();
        return;
      }
    }
    let outcome: PanelOutcome;
    if (failed !== undefined) outcome = failed.panel;
    else if (!done.ok) return;
    else outcome = lost.current ? { kind: 'withheld', dispatched: done.value.dispatched, byRole: true } : { kind: 'answer', answer: done.value };
    // the title was read with values the person may no longer be shown
    const subject = lost.current || outcome.kind === 'withheld' ? {} : { subject: prepared.subject.label };
    const result = { destination: prepared.destination, confirmedAt, parameterNames: prepared.payload.map((entry) => entry.parameter), ...subject, outcome };
    const keeping = await holdResult(state, client, holding, result, done.ok ? done.value : undefined, !gone.current);
    if (gone.current || mine !== generation.current) return;
    const byServer = outcome.kind === 'withheld' && outcome.byRole !== true ? { withheldByServer: true as const } : {};
    finish({ kind: outcome.kind, ...byServer, returnTo: request.returnTo, held: keeping });
  };

  /** Cancel, Escape and the ×: before the confirmation a denial of the approval held; after it, a stop of the wait. */
  const cancel = (): void => {
    if (sending.current !== undefined && step.kind === 'sending') {
      sending.current.abort();
      return;
    }
    dispose();
    finish(undefined);
  };

  const unchecked = display.why === 'unchecked' || unsent;
  const retry = (): void => {
    setUnsent(false);
    display.retry();
  };
  return { chosen, step, lost: isLost, choose, again, send, cancel, isSending: step.kind === 'sending', prepared: display.content, waiting: display.why === 'checking', unchecked, retry };
}
