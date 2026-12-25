import { randomUUID } from 'node:crypto';
import { ASSISTANT_EPOCH_HEADER, ExtensionRefusal, assistantThreadTurnWriteSchema, type AssistantThreadResponse, type AssistantThreadTurnWrite, type ExtensionLogger, type ExtensionRequest, type RecordQueue, sourceVersionNow, withheldByPolicy } from '@neburyx/contracts';
import { recordLostAccess } from '../agent-run/lost-access.js';
import { THREAD_CONTEXT_ACTION } from './thread-delivery.js';
import { holdsUnmaskedTurns, presentThread } from './thread-present.js';
import { AssistantThreadStoreError, type AssistantContextTurn, type AssistantThreadStore } from './thread-store.js';

export interface TurnThreadDeps {
  readonly threads: () => AssistantThreadStore | undefined;
  readonly queue: () => RecordQueue | undefined;
  readonly now: () => number;
  readonly logger: () => ExtensionLogger | undefined;
}

/** What a turn leaves of itself in its thread, before the schema has seen it: references and metadata, never text. */
type TurnThreadInput = Omit<AssistantThreadTurnWrite, 'id' | 'investigationId' | 'userId' | 'at' | 'policyVersion'>;

export interface TurnThread {
  /** The id of the turn's row, made when the turn started, so a write that is tried again is one write. */
  readonly turnId: string;
  /** The count the turn read before it did any work, or undefined when it could not be read (then nothing is stored and no text of the turn's model calls is kept). */
  readonly epoch: number | undefined;
  /** The guard of a write of the turn's run record could not be read: nothing of the turn is stored in its thread from now on (the failure is counted as a failed record write). */
  suppress(): void;
  /** Builds the write through the strict schema and hands it to the queue of the records; it never waits and never throws. */
  write(input: TurnThreadInput): void;
  /** A write that was refused before it was built (a binding the classifier could not have approved): nothing is stored, and the failure is counted as a failed record write. */
  refused(step: string): void;
  /** The person's last `limit` turns of the thread as the router's context; a thread that cannot be read is counted as a failed record and gives none, so the turn goes on without it. */
  context(limit: number): Promise<readonly AssistantContextTurn[]>;
  /** The person's last `limit` turns of the thread as a read of it presents them for this mask and sensitivity version, for the loop's text context; a thread that cannot be read is counted as a failed record and gives none. */
  text(limit: number, maskNow: boolean, sensitivityVersion: () => string | undefined): Promise<AssistantThreadResponse | undefined>;
}

/**
 * The thread side of a turn. The investigation's epoch is read first, before the turn does any other work, and the write at the end is refused by the database when the epoch has moved, so a turn that began before a close cannot write after it.
 * A turn whose epoch cannot be read writes nothing; the failure is counted as a failed record write, and the turn is answered as before.
 */
export async function openTurnThread(deps: TurnThreadDeps, request: ExtensionRequest, started: { readonly sourceId: string; readonly investigationId: string; readonly turnId?: string }): Promise<TurnThread | undefined> {
  const store = deps.threads();
  if (store === undefined) return undefined;
  const turnId = started.turnId ?? randomUUID();
  // an id the panel chose that another person's thread or another investigation already holds is refused before the turn does anything: it would otherwise be written as a turn that is already stored
  if (started.turnId !== undefined) {
    let taken = false;
    try {
      taken = await store.turnIdTaken(started.turnId, started.investigationId, request.principalId);
    } catch {
      taken = false;
    }
    if (taken) throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'turn-id' });
  }
  const startedAt = deps.now();

  const failed = (step: string): void => {
    const queue = deps.queue();
    if (queue !== undefined) {
      queue.enqueue({ ids: { turnId, step }, write: () => Promise.reject(new AssistantThreadStoreError()) });
      return;
    }
    try {
      deps.logger()?.warn({ event: 'assistant-thread.not-recorded', turnId, step }, 'the thread of an assistant turn could not be recorded');
    } catch {
      // a logger that fails changes nothing
    }
  };

  let epoch: number | undefined;
  try {
    epoch = await store.epoch(started.investigationId, request.principalId);
  } catch {
    failed('epoch');
  }
  // the count is told to the client with the answer (and before the first line of a stream), so a window that holds this turn can tell it from one that began after a clearing
  if (epoch !== undefined) request.setResponseHeader?.(ASSISTANT_EPOCH_HEADER, String(epoch));
  // the decision the turn starts under: a turn whose access changes while it runs is kept under the earlier one, so it is not current afterwards
  const policyVersion = await sourceVersionNow(request, started.sourceId);
  let suppressed = false;
  let recordedHeldBack = false;
  // one event for the request, however many times its turn reads the thread
  const recordHeldBack = async (): Promise<void> => {
    if (recordedHeldBack) return;
    recordedHeldBack = true;
    await recordLostAccess(request, started.sourceId, { action: THREAD_CONTEXT_ACTION, investigationId: started.investigationId }, { madeMasked: false, stillShown: true });
  };
  return {
    turnId,
    epoch,
    suppress() {
      suppressed = true;
    },
    refused: (step) => failed(step),
    async context(limit) {
      try {
        const turns = await store.readContext(started.investigationId, request.principalId, limit);
        // what an earlier turn matched or cited without the mask stays out of what a masked person's question is read against
        if (!(await withheldByPolicy(request, false))) return turns;
        const kept = turns.filter((turn) => turn.masked);
        if (turns.some((turn) => turn.unmasked)) await recordHeldBack();
        return kept;
      } catch {
        failed('context');
        return [];
      }
    },
    async text(limit, maskNow, sensitivityVersion) {
      try {
        // the version is looked up after the read, as the thread route does, so that a text is never presented under a version older than the one it was read under
        const read = await store.read(started.investigationId, request.principalId, limit);
        const floored = await withheldByPolicy(request, false);
        if (floored && holdsUnmaskedTurns(read)) await recordHeldBack();
        return presentThread(read, maskNow, sensitivityVersion(), floored, await sourceVersionNow(request, started.sourceId));
      } catch {
        failed('context-text');
        return undefined;
      }
    },
    write(input) {
      if (epoch === undefined) return;
      if (suppressed) {
        failed('guard');
        return;
      }
      const known = epoch;
      let turn: AssistantThreadTurnWrite;
      try {
        turn = assistantThreadTurnWriteSchema.parse({ ...input, id: turnId, investigationId: started.investigationId, userId: request.principalId, at: new Date(startedAt), ...(policyVersion === undefined ? {} : { policyVersion }) });
      } catch {
        failed('build');
        return;
      }
      const write = async (): Promise<void> => {
        if (suppressed) throw new AssistantThreadStoreError();
        await store.append(turn, known);
      };
      const queue = deps.queue();
      if (queue !== undefined) {
        queue.enqueue({ ids: { turnId, step: 'append' }, write });
        return;
      }
      try {
        write().catch(() => failed('append'));
      } catch {
        failed('append');
      }
    },
  };
}
