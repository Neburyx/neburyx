import { useCallback, useEffect, useRef } from 'react';
import { useCanvasCommands } from '../canvas/canvas-commands.js';
import { panToShow } from '../canvas/show-item.js';
import { useClientState } from '../state/context.js';
import { coversOf } from '../workspace/canvas-covers.js';
import { sameMembers } from './selected-rows.js';

const reducedMotion = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Asks the canvas to show an item the table has just selected. It looks two frames later, when what the selection opens (the inspector, the selection bar) is on the page and can cover the item.
 * A pan holds for the selection it was asked with: when that changes, a waiting pan is dropped and a running one stops, so neither can land after a later change.
 */
export function useShowSelected(): (key: string, centre?: boolean) => void {
  const commands = useCanvasCommands();
  const state = useClientState();
  const latest = useRef(commands);
  latest.current = commands;
  const waiting = useRef(0);
  const asked = useRef<ReadonlySet<string>>(undefined);
  useEffect(() => {
    const view = state.presentation.view;
    const unsubscribe = view.subscribe(() => {
      if (asked.current === undefined || sameMembers(asked.current, view.getState().selection)) return;
      asked.current = undefined;
      cancelAnimationFrame(waiting.current);
      // only a pan that was started can be running
      if (waiting.current === 0) latest.current?.stopPan();
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(waiting.current);
    };
  }, [state]);
  return useCallback((key, centre) => {
    cancelAnimationFrame(waiting.current);
    asked.current = state.presentation.view.getState().selection;
    const look = (): void => {
      waiting.current = 0;
      const region = document.querySelector('.canvas-region');
      // an item a collapsed group keeps off the drawing is shown by what stands for it
      const item = latest.current?.boxOf(state.presentation.view.getState().standIns.get(key) ?? key);
      if (region === null || item === undefined) return;
      const delta = panToShow(item, region.getBoundingClientRect(), coversOf(region), centre);
      if (delta !== undefined) latest.current?.panBy(delta, !reducedMotion());
    };
    waiting.current = requestAnimationFrame(() => {
      waiting.current = requestAnimationFrame(look);
    });
  }, [state]);
}
