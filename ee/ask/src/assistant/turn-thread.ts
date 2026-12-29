import { randomUUID } from 'node:crypto';
import { type EdgeRef, type ElementRef, ASSISTANT_EPOCH_HEADER, COMMUNITY_POLICY_VERSION, ExtensionRefusal, assistantThreadTurnWriteSchema, type AssistantThreadResponse, type AssistantThreadTurnWrite, type ExtensionLogger, type ExtensionRequest, type RecordQueue, sourceVersionNow, withheldByPolicy, isAccessChanged, rulesFailureOf } from '@neburyx/contracts';
import { gateCodeOf } from '@neburyx/ee-assistant-agent';
import { isAuditUnavailableError } from '../audit-unavailable.js';
import { recordLostAccess } from '../agent-run/lost-access.js';
import { THREAD_CONTEXT_ACTION } from './thread-delivery.js';
import { holdsModelText } from './server-sentences.js';
import { elementsOfTurn, givenReads, holdsTitledRefusal, holdsUnmaskedTurns, presentThread, type TurnChecks } from './thread-present.js';
import { checkTurns } from './thread-route.js';
import { ACCESS_UNCHECKED_CAUSE, AssistantThreadStoreError, type AssistantContextTurn, type AssistantThreadRead, type AssistantThreadStore } from './thread-store.js';

/** What stands for a check that could not be made: every turn counts as made under other access, so only its question is given. */
const nothingChecked = (): TurnChecks => ({ sourceChanged: true, restricted: true, of: new Map() });

/** A failure of a read of earlier turns or of their elements that is the turn's own: a change of access, a lost grant, a failure of the type rules or an event that could not be stored. Any other leaves the turn to go on without them. */
export const endsTheTurn = (error: unknown): boolean => isAccessChanged(error) || rulesFailureOf(error) !== undefined || isAuditUnavailableError(error) || gateCodeOf(error) !== undefined;

/** The earlier turns as the store holds them and what may be drawn of them now. */
interface Standing {
  readonly read: AssistantThreadRead;
  readonly floored: boolean;
  readonly sourceVersion: string | undefined;
  readonly checks: TurnChecks | undefined;
}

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
  /**
   * Builds the write through the strict schema and hands it to the queue of the records; it never waits and never throws. `look` is asked where the write has waited, with its locks held: a refusal of it
   * keeps nothing, and a look that could not be made keeps the turn without what was read for it.
   */
  write(input: TurnThreadInput, look?: () => Promise<void>): void;
  /** A write that was refused before it was built (a binding the classifier could not have approved): nothing is stored, and the failure is counted as a failed record write. */
  refused(step: string): void;
  /**
   * The person's last `limit` turns of the thread as the router's context: only those a read of the thread would draw now, so nothing of a turn of other access, of a source since changed or not checked. A thread that cannot be read is counted as
   * a failed record and gives none, so the turn goes on without it; a change of access, a lost grant or an event that could not be stored rejects.
   */
  context(limit: number): Promise<readonly AssistantContextTurn[]>;
  /** The person's last `limit` turns of the thread as a read of it presents them for this mask and sensitivity version, for the loop's text context; it gives none, or rejects, as `context` does. `noted` is told what that text was written from. */
  text(limit: number, maskNow: boolean, sensitivityVersion: () => string | undefined, noted?: WrittenFrom): Promise<AssistantThreadResponse | undefined>;
}

/** Told the references the drawn answers of earlier turns were written from, or nothing when they cannot all be named. */
export type WrittenFrom = (refs: readonly (ElementRef | EdgeRef)[] | undefined) => void;

/**
 * What the drawn text of the earlier turns was written from: what each names and what its model was given. Nothing when one holds a model's words, or a refusal that names an element, and no list; where a type is hidden neither is drawn, so none is missing.
 */
function writtenFrom(read: AssistantThreadRead, presented: AssistantThreadResponse, checks: TurnChecks | undefined): (ElementRef | EdgeRef)[] | undefined {
  const restricted = checks?.restricted === true;
  const drawn = new Set(presented.turns.flatMap((turn) => (turn.answer === undefined ? [] : [turn.id])));
  const refs: (ElementRef | EdgeRef)[] = [];
  for (const turn of read.turns) {
    const answer = turn.stored?.answer;
    if (!drawn.has(turn.id) || answer === undefined) continue;
    if (answer.given === undefined && !restricted && (holdsModelText(answer) || holdsTitledRefusal(answer))) return undefined;
    const { entities, relationships } = elementsOfTurn(turn);
    // words withheld from the person are not in the context, so what only they were written from is not either
    const listed = !restricted || givenReads(turn.id, answer, checks) ? (answer.given ?? []) : [];
    refs.push(...listed, ...entities, ...relationships);
  }
  return refs;
}

/** The turn as it may be inserted once the person was looked at again: itself, without its answer and what it names where the look could not be made, and none where access has changed. */
async function looked(turn: AssistantThreadTurnWrite, look: () => Promise<void>): Promise<AssistantThreadTurnWrite | undefined> {
  try {
    await look();
    return turn;
  } catch (error) {
    // a waiting turn has no form without its subject
    if (error instanceof ExtensionRefusal || turn.outcome === 'waiting') return undefined;
    const { answer: _answer, ...rest } = turn;
    return { ...rest, cause: ACCESS_UNCHECKED_CAUSE, entities: [], citationRefs: [] };
  }
}

/**
 * The thread side of a turn. The investigation's epoch is read first, before the turn does any other work, and the write at the end is refused by the database when the epoch has moved, so a turn that began before a close cannot write after it.
 * A turn whose epoch cannot be read writes nothing; the failure is counted as a failed record write, and the turn is answered as before.
 */
export async function openTurnThread(deps: TurnThreadDeps, request: ExtensionRequest, started: { readonly sourceId: string; readonly investigationId: string; readonly turnId?: string; readonly policyVersion?: string }): Promise<TurnThread | undefined> {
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
  // the decision the turn's reads are made under: it is kept with the turn, so a turn is not current once access differs
  const { policyVersion } = started;
  let suppressed = false;
  let recordedHeldBack = false;
  // one event for the request, however many times its turn reads the thread
  const recordHeldBack = async (): Promise<void> => {
    if (recordedHeldBack) return;
    recordedHeldBack = true;
    await recordLostAccess(request, started.sourceId, { action: THREAD_CONTEXT_ACTION, investigationId: started.investigationId }, { madeMasked: false, stillShown: true });
  };

  const readStanding = async (limit: number): Promise<Standing> => {
    const read = await store.read(started.investigationId, request.principalId, limit);
    const floored = await withheldByPolicy(request, false);
    // the version is looked up after the read, as the thread route does, so that a text is never presented under a version older than the one it was read under
    const sourceVersion = await sourceVersionNow(request, started.sourceId);
    const checks = await checkTurns(request, { id: started.investigationId, sourceId: started.sourceId }, read, sourceVersion, floored).catch((error: unknown) => {
      if (endsTheTurn(error)) throw error;
      try {
        deps.logger()?.warn({ event: 'assistant-thread.not-checked', turnId }, 'the earlier turns of a thread could not be checked');
      } catch {
        // a logger that fails changes nothing
      }
      return nothingChecked();
    });
    return { read, floored, sourceVersion, checks };
  };
  // read and checked once for the turn: the router, the view answer and the loop are given the same turns, and the elements are read again once
  let standing: { readonly limit: number; readonly of: Promise<Standing> } | undefined;
  const standingOf = (limit: number): Promise<Standing> => {
    if (standing?.limit !== limit) standing = { limit, of: readStanding(limit) };
    return standing.of;
  };
  /** The turns a read of the thread would draw now; `undefined` for all of them, which is what a read draws with no sign-in, so nothing is read or checked to learn it. */
  const drawnNow = async (limit: number): Promise<ReadonlySet<string> | undefined> => {
    if (policyVersion === COMMUNITY_POLICY_VERSION) return undefined;
    const { read, floored, sourceVersion, checks } = await standingOf(limit);
    return new Set(presentThread(read, false, undefined, floored, sourceVersion, checks).turns.flatMap((turn) => (turn.accessChanged === true || turn.unchecked === true ? [] : [turn.id])));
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
        // what an earlier turn matched or cited without the mask stays out of what a masked person's question is read against
        const drawn = await drawnNow(limit);
        const stored = await store.readContext(started.investigationId, request.principalId, limit);
        const floored = await withheldByPolicy(request, false);
        // asked of every stored turn: one made under other access is left out below, and it is still one the person may no longer see
        if (floored && stored.some((turn) => turn.unmasked)) await recordHeldBack();
        return stored.filter((turn) => (drawn?.has(turn.id) ?? true) && (!floored || turn.masked));
      } catch (error) {
        if (endsTheTurn(error)) throw error;
        failed('context');
        return [];
      }
    },
    async text(limit, maskNow, sensitivityVersion, noted) {
      try {
        const { read, floored, sourceVersion, checks } = await standingOf(limit);
        if (floored && holdsUnmaskedTurns(read)) await recordHeldBack();
        const presented = presentThread(read, maskNow, sensitivityVersion(), floored, sourceVersion, checks);
        noted?.(writtenFrom(read, presented, checks));
        return presented;
      } catch (error) {
        if (endsTheTurn(error)) throw error;
        failed('context-text');
        return undefined;
      }
    },
    write(input, look) {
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
        await store.append(turn, known, look === undefined ? undefined : () => looked(turn, look));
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
