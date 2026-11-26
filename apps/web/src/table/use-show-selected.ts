import { useCallback, useEffect, useRef } from 'react';
import { useCanvasCommands } from '../canvas/canvas-commands.js';
import { panToShow } from '../canvas/show-item.js';
import { coversOf } from '../workspace/canvas-covers.js';

const reducedMotion = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Asks the canvas to show an item the table has just selected. It looks two frames later, when what the selection opens (the inspector, the selection bar) is on the page and can cover the item.
 */
export function useShowSelected(): (key: string) => void {
  const commands = useCanvasCommands();
  const latest = useRef(commands);
  latest.current = commands;
  const waiting = useRef(0);
  useEffect(() => () => cancelAnimationFrame(waiting.current), []);
  return useCallback((key) => {
    cancelAnimationFrame(waiting.current);
    waiting.current = requestAnimationFrame(() => {
      waiting.current = requestAnimationFrame(() => {
        const region = document.querySelector('.canvas-region');
        const point = latest.current?.anchorOf(key);
        if (region === null || point === undefined) return;
        const delta = panToShow(point, region.getBoundingClientRect(), coversOf(region));
        if (delta !== undefined) latest.current?.panBy(delta, !reducedMotion());
      });
    });
  }, []);
}
