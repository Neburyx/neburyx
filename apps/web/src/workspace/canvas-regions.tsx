import { useLayoutEffect, useRef } from 'react';
import { useOccupant, type SlotName } from './slots.js';
import { keepZoomClear } from './zoom-keep-clear.js';

const REGIONS: readonly { readonly slot: SlotName; readonly className: string }[] = [
  { slot: 'tool-strip', className: 'region-tool-strip' },
  { slot: 'toggles', className: 'region-toggles' },
  { slot: 'zoom-controls', className: 'region-zoom-controls' },
  { slot: 'floating', className: 'region-floating' },
];

function Region({ slot, className }: { readonly slot: SlotName; readonly className: string }) {
  const Occupant = useOccupant(slot);
  const place = useRef<HTMLDivElement>(null);
  const present = Occupant !== undefined;
  useLayoutEffect(() => (slot === 'zoom-controls' && present && place.current !== null ? keepZoomClear(place.current) : undefined), [slot, present]);
  if (Occupant === undefined) return null;
  return (
    <div ref={place} className={`region ${className}`}>
      <Occupant />
    </div>
  );
}

export function CanvasRegions() {
  return (
    <>
      {REGIONS.map((region) => (
        <Region key={region.slot} {...region} />
      ))}
    </>
  );
}
