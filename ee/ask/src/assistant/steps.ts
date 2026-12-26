import { ExtensionRefusal, type AssistantRead, type AssistantReadKind, type AuditSink, type ExtensionRequest } from '@neburyx/contracts';
import { subjectOf } from './reads.js';
import { isBookkeepingStep } from './step-classification.js';
import { shareHeld } from './told.js';
import { storeThreadDelivery } from './thread-delivery.js';
import { checkTurnAccess, noteEventLost } from './turn-audit.js';

export const STEP_PART_ACTION = 'assistant.turn.part';

interface StepDelivery {
  readonly durable: () => AuditSink | undefined;
  readonly scope: { readonly id: string; readonly sourceId: string };
  /** Throws when nothing of the source may be sent any more. */
  readonly confirm?: () => Promise<unknown>;
}

const deliveries = new WeakMap<ExtensionRequest, StepDelivery>();

/** Names the writer and the investigation the delivery events of a request's streamed parts are stored on; a request with none cannot deliver a data-bearing part. */
export function bindStepDelivery(request: ExtensionRequest, delivery: StepDelivery): void {
  deliveries.set(request, delivery);
}

/**
 * Tells the client of a streamed turn which step is about to run. Every method does nothing for a request that is not streamed. A part is sent in order, and a data-bearing one (see `STEP_PART_CLASS`) only after its own event is stored on the durable writer;
 * when that fails, or the source may no longer be sent from, the part and every later one are withheld and `settled` throws the refusal, so the turn ends with it. So it does when the access of the turn has changed since it started, and then nothing more of the turn is sent.
 */
export interface StepEmitter {
  routing(): void;
  readingView(): void;
  /** A read: the tool's name, the plain-words label of an intent that has one, and the values the registry's parameter check accepted for it (the subject, as the confirmation card shows it). */
  reading(tool: string, label: string | undefined, values?: Readonly<Record<string, string>>, kind?: AssistantReadKind): void;
  /** A read that has finished, as the answer will list it. */
  readDone(read: AssistantRead): void;
  answering(): void;
  /** Resolves when every part told so far has been sent or withheld; throws what withheld one: `AUDIT_UNAVAILABLE` when its event could not be stored, else the refusal of the access or of the source. */
  settled(): Promise<void>;
}

const emitters = new WeakMap<ExtensionRequest, StepEmitter>();

/** A copy of a request (with another signal) tells its steps to the same stream, with the same numbering, and holds what the request holds. */
export function shareSteps(from: ExtensionRequest, to: ExtensionRequest): void {
  emitters.set(to, stepsOf(from));
  shareHeld(from, to);
}

function create(request: ExtensionRequest): StepEmitter {
  let n = 0;
  let failed: { readonly error: unknown } | undefined;
  let tail: Promise<void> = Promise.resolve();
  const send = (phase: 'routing' | 'reading-view' | 'reading' | 'read-done' | 'answering', rest: Record<string, unknown> = {}): void => {
    if (request.emit === undefined) return;
    n += 1;
    const members = { n, phase, ...rest };
    tail = tail.then(async () => {
      if (failed !== undefined) return;
      if (!isBookkeepingStep(members)) {
        const delivery = deliveries.get(request);
        try {
          await checkTurnAccess();
          await delivery?.confirm?.();
        } catch (error) {
          failed = { error };
          return;
        }
        try {
          await storeThreadDelivery(delivery?.durable ?? (() => undefined), request, STEP_PART_ACTION, delivery?.scope);
        } catch {
          noteEventLost(STEP_PART_ACTION);
          failed = { error: new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' }) };
          return;
        }
        // the write takes time: what it names leaves only under an access that still holds
        try {
          await checkTurnAccess();
        } catch (error) {
          failed = { error };
          return;
        }
      }
      try {
        request.emit?.('step', members);
      } catch {
        // an event is progress, never part of the answer: a failure to send one changes nothing
      }
    });
  };
  return {
    routing: () => send('routing'),
    readingView: () => send('reading-view'),
    reading: (tool, label, values, kind) => {
      const subject = values === undefined ? undefined : subjectOf(values);
      send('reading', { tool: tool.slice(0, 200), ...(label === undefined ? {} : { label }), ...(subject === undefined ? {} : { subject }), ...(kind === undefined ? {} : { kind }) });
    },
    readDone: (read) => send('read-done', { read }),
    answering: () => send('answering'),
    settled: async () => {
      await tail;
      if (failed !== undefined) throw failed.error;
    },
  };
}

/** The steps of one request, numbered from 1 in the order they are sent. */
export function stepsOf(request: ExtensionRequest): StepEmitter {
  let found = emitters.get(request);
  if (found === undefined) {
    found = create(request);
    emitters.set(request, found);
  }
  return found;
}
