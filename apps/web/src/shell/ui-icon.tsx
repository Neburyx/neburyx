import type { ReactNode } from 'react';
import { UI_ICON_SHAPES, type UiIconName, type UiIconPart } from './ui-icon-shapes.js';

interface UiIconProps {
  readonly name: UiIconName;
  readonly className?: string;
}

function Part({ part }: { readonly part: UiIconPart }) {
  const paint = part.stroke === undefined ? { fill: 'currentColor' } : { fill: 'none', stroke: 'currentColor', strokeWidth: part.stroke, strokeLinecap: 'round' in part ? ('round' as const) : undefined, strokeLinejoin: 'round' in part ? ('round' as const) : undefined };
  return 'circle' in part ? <circle cx={part.circle.cx} cy={part.circle.cy} r={part.circle.r} {...paint} /> : <path d={part.d} {...paint} />;
}

/**
 * A vector symbol drawn in the colour of the text around it. It is never the accessible name of anything: a control
 * whose only content is an icon carries its own label.
 */
export function UiIcon({ name, className }: UiIconProps) {
  const shape = UI_ICON_SHAPES[name];
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={className === undefined ? 'ui-icon' : `ui-icon ${className}`}
      data-icon={name}
      width={shape.width}
      height={shape.height}
      viewBox={`0 0 ${shape.width} ${shape.height}`}
    >
      {shape.parts.map((part, index) => (
        <Part key={index} part={part} />
      ))}
    </svg>
  );
}

/** A label followed by its icon, 2 px apart and centred on the line, as one item of whatever lays it out. */
export function IconLabel({ icon, children }: { readonly icon: UiIconName; readonly children: ReactNode }) {
  return (
    <span className="ui-icon-label">
      {children}
      <UiIcon name={icon} />
    </span>
  );
}
