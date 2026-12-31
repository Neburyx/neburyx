import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { UiIcon } from '../shell/ui-icon.js';
import './side-panel.css';

interface Props {
  readonly title: string;
  readonly closeLabel: string;
  /** What the panel is about: when it changes, the heading takes the focus again. */
  readonly focusKey: string;
  readonly className: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** A panel at the right edge, beside the page and not over it. Its heading takes the focus, and Escape or its button closes it. */
export function SidePanel({ title, closeLabel, focusKey, className, onClose, children }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  useEffect(() => heading.current?.focus(), [focusKey]);
  const onKeyDown = (key: KeyboardEvent) => {
    if (key.key !== 'Escape') return;
    key.preventDefault();
    onClose();
  };
  return (
    <aside className={`side-panel ${className}`} aria-labelledby={headingId} onKeyDown={onKeyDown}>
      <header>
        <h2 id={headingId} ref={heading} tabIndex={-1}>{title}</h2>
        <button type="button" className="sheet-close" aria-label={closeLabel} onClick={onClose}>
          <UiIcon name="close" />
        </button>
      </header>
      {children}
    </aside>
  );
}
