import type { EdgeRef } from '@neburyx/contracts';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import { createEvidenceKindRegistry, kindOf, type EvidenceKindRegistry } from './evidence-kinds.js';

/** Where the focus goes back to: a control, or what finds the control when the panel closes (the one it was may be gone by then). */
type Opener = HTMLElement | null | (() => HTMLElement | null);

export interface Evidence {
  readonly kinds: EvidenceKindRegistry;
  /** The relationship the panel shows; the panel is open exactly while there is one. */
  readonly target: ReadableStore<EdgeRef | undefined>;
  /** Counts the choices that opened the panel on purpose, so the panel takes focus for those and not when it follows the selection. */
  readonly choices: ReadableStore<number>;
  /** Whether a registered kind builds the evidence of this reference. */
  offers(ref: EdgeRef): boolean;
  /** Opens the panel on a relationship by choice; false, and nothing opens, when no kind offers it. `opener` is where focus goes back to when the panel closes. */
  open(ref: EdgeRef, opener?: Opener): boolean;
  /** Opens the panel on another relationship from inside the open panel, by choice: focus goes into the panel and, when it closes, back to the control that opened it first. */
  reopen(ref: EdgeRef): boolean;
  /** Opens the panel on the relationship the selection holds: no choice is counted and no focus moves, so the canvas keeps the keyboard. false when no kind offers it. */
  reveal(ref: EdgeRef): boolean;
  /** Registers a reason for the selection not to open the panel (another panel holds the dock); the function returned takes it back. A choice still opens it. */
  blockReveal(blocked: () => boolean): () => void;
  /** Closes a panel that the selection opened, leaving focus where it is; a panel opened by choice stays. */
  retire(): void;
  /** Moves an open panel to another relationship, as the selection does; it never opens a closed panel and never takes focus. */
  follow(ref: EdgeRef): void;
  close(): void;
  /** Runs before a panel opens by choice, so what else holds the dock can let go of it. */
  onOpening(listener: () => void): () => void;
}

function focusCanvas(): void {
  document.querySelector<HTMLElement>('.graph-canvas')?.focus({ preventScroll: true });
}

export function createEvidence(covered: (ref: EdgeRef) => boolean = () => true): Evidence {
  const kinds = createEvidenceKindRegistry();
  const target = createStore<EdgeRef | undefined>(undefined);
  const choices = createStore(0);
  let opener: Opener = null;
  let revealed = false;
  const listeners = new Set<() => void>();
  const blockers = new Set<() => boolean>();
  const offers = (ref: EdgeRef): boolean => covered(ref) && kindOf(kinds.view.getState(), ref) !== undefined;
  return {
    kinds,
    target: readable(target),
    choices: readable(choices),
    offers,
    open(ref, from = null) {
      if (!offers(ref)) return false;
      for (const listener of [...listeners]) listener();
      opener = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      revealed = false;
      target.setState(ref);
      choices.setState(choices.getState() + 1);
      return true;
    },
    reveal(ref) {
      if (!offers(ref) || [...blockers].some((blocked) => blocked())) return false;
      opener = null;
      revealed = true;
      target.setState(ref);
      return true;
    },
    blockReveal(blocked) {
      blockers.add(blocked);
      return () => void blockers.delete(blocked);
    },
    retire() {
      if (!revealed) return;
      revealed = false;
      target.setState(undefined);
    },
    reopen(ref) {
      if (target.getState() === undefined || !offers(ref)) return false;
      revealed = false;
      target.setState(ref);
      choices.setState(choices.getState() + 1);
      return true;
    },
    follow(ref) {
      if (target.getState() !== undefined && offers(ref)) target.setState(ref);
    },
    close() {
      const back = typeof opener === 'function' ? opener() : opener;
      opener = null;
      revealed = false;
      target.setState(undefined);
      if (back !== null && back.isConnected) back.focus();
      else focusCanvas();
    },
    onOpening(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
