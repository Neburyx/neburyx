import { useCallback, useEffect, useRef } from 'react';
import { useCanvasCommands } from '../canvas/canvas-commands.js';
import { panToShow } from '../canvas/show-item.js';
import { useClientState } from '../state/context.js';
import { coversOf } from '../workspace/canvas-covers.js';

const reducedMotion = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Asks the canvas to show an item the table has just selected. It looks two frames later, when what the selection opens (the inspector, the selection bar) is on the page and can cover the item.
 */
export function useShowSelected(): (key: string) => void {
  const commands = useCanvasCommands();
  const state = useClientState();
  const latest = useRef(commands);
  latest.current = commands;
  const waiting = useRef(0);
  useEffect(() => () => cancelAnimationFrame(waiting.current), []);
  return useCallback((key) => {
    cancelAnimationFrame(waiting.current);
    waiting.current = requestAnimationFrame(() => {
      waiting.current = requestAnimationFrame(() => {
        const region = document.querySelector('.canvas-region');
        // an item a collapsed group keeps off the drawing is shown by what stands for it
        const point = latest.current?.anchorOf(state.presentation.view.getState().standIns.get(key) ?? key);
        if (region === null || point === undefined) return;
        const delta = panToShow(point, region.getBoundingClientRect(), coversOf(region));
        if (delta !== undefined) latest.current?.panBy(delta, !reducedMotion());
      });
    });
  }, [state]);
}
