import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useApiClient } from '../api/client-context.js';
import { useCanvasCommands } from '../canvas/canvas-commands.js';
import { demoCasesOf } from '../first-run/demo-case.js';
import { newDemoOpen, useDemoCaseOpen } from '../first-run/use-demo-case-open.js';
import { DEMO_OPENING } from '../investigations/messages.js';
import { isViewOnly } from '../shell/person.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { EXPLORE_PATH } from '../shell/navigation.js';
import { useCurrentSource } from '../shell/use-current-source.js';
import { useClientState, useSessionMask } from '../state/context.js';
import { elementKey } from '../state/keys.js';
import { useStoreSelector } from '../state/store.js';
import { entityBox, keepWorkBox, scopeBox, searchBox, type Box } from './anchors.js';
import { TOUR_STEPS } from './tour-copy.js';
import { TourOverlay, TourWaiting } from './tour-overlay.js';
import { demoNotOpened, endTour, openingDemo, showStep, startTour, tourState, waitForInvestigation } from './tour-store.js';

const HOME = '/';
/** Counts the demo opens of this load of the page. */
let opens = 0;
const INVESTIGATION_PATH = /^\/explore\/[^/]+$/;

/** An address of one investigation; the bare Explore page has no investigation. */
function isInvestigationPath(pathname: string): boolean {
  return pathname.startsWith(EXPLORE_PATH) && INVESTIGATION_PATH.test(pathname);
}

/**
 * The guided tour: the overlay, the walk from Home into the demo case, the stored choice and the automatic start.
 * The one thing it reads from a source is the demo case it opens; it never expands or saves.
 */
export function TourHost() {
  const client = useApiClient();
  const shell = useShellData();
  const navigate = useNavigate();
  const { pathname, key: locationKey, state: navigationState } = useLocation();
  const clientState = useClientState();
  const canvas = useCanvasCommands();
  const state = useStoreSelector(tourState, (value) => value);
  const current = useCurrentSource().current;
  const sourceId = current?.kind === 'bound' ? current.source.id : current?.kind === 'bound-unknown' ? current.sourceId : undefined;
  const starting = useStoreSelector(clientState.investigation, (investigation) => investigation.record?.startingEntity);
  const expected = useRef<string>(HOME);
  const openDemoCase = useDemoCaseOpen();
  const opening = useRef<AbortController | undefined>(undefined);
  /** The mark of the open the tour is waiting for, unlike that of any other, also one that the history of the tab still holds. */
  const awaited = useRef('');
  const mask = useSessionMask();
  const me = answeredData(shell.me);
  const principalId = me?.principal.id;
  const viewOnly = isViewOnly(me);
  const started = useRef(false);
  const seen = useRef({ pathname, locationKey });
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const stateRef = useRef<unknown>(navigationState);
  stateRef.current = navigationState;
  const [offer, setOffer] = useState(false);
  const returnTo = useRef<Element | null>(null);
  const demo = demoCasesOf(answeredData(shell.sources)?.items ?? [])[0];

  // what had the focus when the tour started, so it goes back there when the tour closes
  useEffect(() => {
    let was = tourState.getState().mode;
    return tourState.subscribe(() => {
      const now = tourState.getState().mode;
      if (was === 'off' && now !== 'off') {
        returnTo.current = document.activeElement;
        expected.current = pathRef.current;
      }
      if (was !== 'off' && now === 'off') {
        // a tour that ends while its demo case is opening takes the open with it, at once
        opening.current?.abort();
        const target = returnTo.current;
        returnTo.current = null;
        if (target instanceof HTMLElement && target.isConnected && (document.activeElement === document.body || document.activeElement === null || document.activeElement.closest('.tour-layer, .tour-waiting') !== null)) target.focus();
      }
      was = now;
    });
  }, []);

  // the automatic start: once per page load, only when the preferences were read and hold no tour, and only where Home's search box is
  // (a first-run page may hold the search of a demo source with no demo case; it is not Home's, so the tour waits for the Home that follows)
  useEffect(() => {
    const controller = new AbortController();
    void client.getPreferences(controller.signal).then((answer) => {
      if (!controller.signal.aborted) setOffer(answer.ok && answer.value.preferences.tour === undefined);
    });
    return () => controller.abort();
  }, [client]);

  useEffect(() => {
    if (!offer || started.current || pathname !== HOME) return undefined;
    const begin = (): boolean => {
      // the search of a first-run page is not Home's: the tour waits for the Home that follows
      if (started.current || document.querySelector('.home-search') === null || document.querySelector('.first-run .home-search') !== null) return false;
      started.current = true;
      if (tourState.getState().mode === 'off') {
        expected.current = HOME;
        startTour();
      }
      return true;
    };
    if (begin()) return undefined;
    const observer = new MutationObserver(() => {
      if (begin()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [offer, pathname]);

  // navigating away ends the tour and stores nothing; the wait for an investigation keeps it
  useEffect(() => {
    const mode = tourState.getState().mode;
    const moved = seen.current.pathname !== pathname;
    const navigated = seen.current.locationKey !== locationKey;
    seen.current = { pathname, locationKey };
    // while the demo case opens, any navigation but its own arrival ends the tour, also one that keeps the path
    if (mode === 'opening') {
      if (!navigated) return;
      // only the demo case is the tour's: a held open lands on the investigation already open, and another open lands on its own
      const shown = (stateRef.current as { demoOpen?: unknown } | null | undefined)?.demoOpen === awaited.current;
      if (isInvestigationPath(pathname) && shown) {
        expected.current = pathname;
        showStep(1);
      } else endTour();
      return;
    }
    // only a change of address is judged; a change of step is the tour's own move
    if (!moved) return;
    if (mode === 'off' || mode === 'waiting') {
      if (mode === 'waiting' && isInvestigationPath(pathname)) {
        expected.current = pathname;
        showStep(1);
      }
      return;
    }
    if (pathname !== expected.current) endTour();
  }, [pathname, locationKey]);

  // leaving the application, or a change of what the open depends on, ends it
  useEffect(() => () => opening.current?.abort(), [mask, principalId, viewOnly]);

  const step = state.mode === 'step' ? state.step : -1;
  const startKey = sourceId === undefined || starting === null || starting === undefined ? undefined : elementKey({ sourceId, entityType: starting.entityType, stableId: starting.stableId });

  const measure = useCallback((): Box | undefined => {
    if (step === 0) return searchBox();
    if (step === 1) return scopeBox();
    if (step === 2) {
      if (startKey === undefined || canvas === undefined) return undefined;
      try {
        return entityBox(canvas.anchorOf(startKey));
      } catch {
        return undefined;
      }
    }
    return step === 3 ? keepWorkBox() : undefined;
  }, [step, startKey, canvas]);

  const finish = useCallback(
    (value: 'completed' | 'skipped'): void => {
      endTour();
      // a failed store of a convenience is not worth a message; the tour is offered again at the next visit
      void Promise.resolve(client.putPreferences({ preferences: { tour: value } })).catch(() => undefined);
    },
    [client],
  );
  const skip = useCallback((): void => finish('skipped'), [finish]);

  const next = (): void => {
    if (step === TOUR_STEPS.length - 1) {
      finish('completed');
      return;
    }
    if (step > 0) {
      showStep(step + 1);
      return;
    }
    if (demo === undefined) {
      waitForInvestigation();
      return;
    }
    const controller = newDemoOpen();
    opening.current = controller;
    // an open that is ended, by another one or a change, leaves no tour waiting for it
    controller.signal.addEventListener('abort', () => {
      if (tourState.getState().mode === 'opening') endTour();
    });
    openingDemo();
    awaited.current = `${String(performance.timeOrigin)}:${String((opens += 1))}`;
    void openDemoCase(demo, controller.signal, awaited.current).then((failed) => {
      if (failed !== undefined && !controller.signal.aborted && tourState.getState().mode === 'opening') demoNotOpened(failed);
    });
  };

  const back = (): void => {
    if (step === 1 && pathname !== HOME) {
      expected.current = HOME;
      navigate(HOME);
    }
    showStep(Math.max(0, step - 1));
  };

  if (state.mode === 'waiting') return <TourWaiting onSkip={skip} />;
  if (state.mode === 'opening') return <TourWaiting text={DEMO_OPENING} takesFocus onSkip={skip} />;
  if (state.mode !== 'step') return null;
  return <TourOverlay step={state.step} problem={state.problem} measure={measure} onSkip={skip} onBack={back} onNext={next} />;
}
