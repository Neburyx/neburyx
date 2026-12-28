import type { ElementRef } from '@neburyx/contracts';
import type { BannerController } from './banner-controller.js';
import type { BannerState } from './banner-state.js';
import { cancelledHeadline, CANCELLED_CHIP, PATHS_CANCELLED_HEADLINE, PATHS_CANCELLED_SIDE_LABEL, CANCELLED_SIDE_LABEL, CANCELLED_TEXT, PREVIEW_CANCELLED_HEADLINE, PREVIEW_CANCELLED_SIDE_LABEL, RUN_AGAIN, RUNNING_CHIP, RUNNING_TEXT, runningHeadline, runningSideLabel, type RequestKind } from './copy.js';

const RUNNING_BANNER_ID = 'running';
const CANCELLED_BANNER_ID = 'cancelled';

/** How long a request runs before its Running state is shown, so that a read that answers at once never flashes a banner. */
export const RUNNING_DELAY_MS = 1000;
/** How often the elapsed time of the Running state is redrawn. */
const TICK_MS = 200;

interface TrackedCall {
  readonly kind: RequestKind;
  readonly ref: ElementRef;
  /** Stops the request: aborts its fetch. */
  readonly cancel: () => void;
  /** Sends the same request again. */
  readonly again: () => void;
  /** The text of its Running state, when it has a line of its own. */
  readonly runningText?: string;
}

interface TrackedHandle {
  /** True once the person cancelled it; the request's caller then drops any answer and leaves what it had. */
  readonly cancelled: boolean;
  /** Cancels the request as the person's Cancel does: its Running state goes and the Cancelled state is shown. */
  cancel(): void;
  /** The request ended (answered, failed, or was superseded): its Running state goes, without a Cancelled state. */
  finish(): void;
}

export interface RequestTracker {
  begin(call: TrackedCall): TrackedHandle;
}

export interface RequestTrackerDeps {
  /** The title a loaded node is shown by, under the masking in force; undefined when it is not loaded (nothing is guessed from the reference). */
  readonly titleOf: (ref: ElementRef) => string | undefined;
  /** The source's server-side timeout in milliseconds; undefined when it is not known. */
  readonly timeoutOf: (sourceId: string) => number | undefined;
  /** The workspace on screen: a request's Running state is shown only in the one it began in. */
  readonly workspace?: () => string;
  readonly now?: () => number;
  /** Overrides `RUNNING_DELAY_MS`; for tests only. */
  readonly delayMs?: number;
}

interface Entry {
  readonly call: TrackedCall;
  readonly workspace: string;
  readonly startedAt: number;
  readonly seq: number;
  due: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  cancelled: boolean;
  open: boolean;
}

/**
 * The requests the canvas has in flight, shown on the banner: the newest one past `RUNNING_DELAY_MS` as Running, with its elapsed time against the source's timeout and a Cancel; a request
 * the person cancels as Cancelled, with Run again. A failure banner of another request is never replaced by Running, and a request that ends takes only its own state away.
 */
export function createRequestTracker(banner: BannerController, deps: RequestTrackerDeps): RequestTracker {
  const now = deps.now ?? Date.now;
  const onScreen = deps.workspace ?? (() => '');
  const entries: Entry[] = [];
  let begun = 0;
  /** The requests begun up to the person's last cancel; only a request begun after it may take the place of the Cancelled state. */
  let cancelledAfter = -1;
  let ticker: ReturnType<typeof setInterval> | undefined;
  /** What a screen reader was last told of a request named something of it; that text stays in the page until it is told again. */
  let spokenNamed = false;

  const showing = (): BannerState | undefined => banner.view.getState().banner;
  const replaceable = (newest: Entry): boolean => {
    const current = showing();
    if (current === undefined || current.id === RUNNING_BANNER_ID || current.yields === true) return true;
    return current.id === CANCELLED_BANNER_ID && newest.seq > cancelledAfter;
  };

  const runningState = (entry: Entry, title: string | undefined): BannerState => {
    const elapsedMs = now() - entry.startedAt;
    const limitMs = deps.timeoutOf(entry.call.ref.sourceId);
    return {
      id: RUNNING_BANNER_ID,
      tone: 'neutral',
      chip: RUNNING_CHIP,
      headline: runningHeadline(entry.call.kind, title, elapsedMs, limitMs),
      text: entry.call.runningText ?? RUNNING_TEXT,
      ...(limitMs === undefined ? {} : { sideLabel: runningSideLabel(limitMs) }),
      actions: [{ id: 'cancel', label: 'Cancel', run: () => cancelByPerson(entry) }],
      dismissible: false,
    };
  };

  function stopTicker(): void {
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
  }

  function render(): void {
    const newest = [...entries].reverse().find((entry) => entry.due && entry.workspace === onScreen());
    if (newest === undefined) {
      // a slow request of another workspace keeps the redraw, so that its state is back when its workspace is
      if (entries.some((entry) => entry.due)) ticker ??= setInterval(render, TICK_MS);
      else stopTicker();
      if (showing()?.id === RUNNING_BANNER_ID) banner.dismiss(RUNNING_BANNER_ID);
      return;
    }
    if (!replaceable(newest)) return;
    const title = deps.titleOf(newest.call.ref);
    const fresh = showing()?.id !== RUNNING_BANNER_ID;
    // a name that is withheld now is taken back from what was told, too
    const withdraw = !fresh && spokenNamed && title === undefined;
    if (fresh || withdraw) spokenNamed = title !== undefined && newest.call.kind !== 'paths';
    banner.show({ ...runningState(newest, title), ...(withdraw ? { announce: true } : {}) });
    ticker ??= setInterval(render, TICK_MS);
  }

  function leave(entry: Entry): void {
    if (!entry.open) return;
    entry.open = false;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entries.splice(entries.indexOf(entry), 1);
  }

  function cancelByPerson(entry: Entry): void {
    if (!entry.open) return;
    entry.cancelled = true;
    cancelledAfter = begun;
    leave(entry);
    entry.call.cancel();
    const preview = entry.call.kind === 'preview';
    const paths = entry.call.kind === 'paths';
    banner.show({
      id: CANCELLED_BANNER_ID,
      tone: 'neutral',
      chip: CANCELLED_CHIP,
      headline: preview ? PREVIEW_CANCELLED_HEADLINE : paths ? PATHS_CANCELLED_HEADLINE : cancelledHeadline(),
      text: CANCELLED_TEXT,
      sideLabel: preview ? PREVIEW_CANCELLED_SIDE_LABEL : paths ? PATHS_CANCELLED_SIDE_LABEL : CANCELLED_SIDE_LABEL,
      actions: [
        {
          id: 'run-again',
          label: RUN_AGAIN,
          run: () => {
            banner.dismiss(CANCELLED_BANNER_ID);
            entry.call.again();
          },
        },
      ],
    });
    if (!entries.some((each) => each.due)) stopTicker();
  }

  return {
    begin(call) {
      const entry: Entry = { call, workspace: onScreen(), startedAt: now(), seq: ++begun, due: false, timer: undefined, cancelled: false, open: true };
      entries.push(entry);
      entry.timer = setTimeout(() => {
        if (!entry.open) return;
        entry.due = true;
        render();
      }, deps.delayMs ?? RUNNING_DELAY_MS);
      return {
        get cancelled() {
          return entry.cancelled;
        },
        cancel() {
          cancelByPerson(entry);
        },
        finish() {
          if (!entry.open) return;
          leave(entry);
          render();
        },
      };
    },
  };
}
