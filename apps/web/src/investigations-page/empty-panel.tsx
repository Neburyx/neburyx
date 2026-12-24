import { useEffect, useRef, type ReactNode, type RefObject } from 'react';

export interface EmptyPanelProps {
  readonly title: string;
  readonly text: string;
  /** Whether what the panel took the place of had the focus, so that the panel takes it. */
  readonly hadFocus: RefObject<boolean>;
  readonly children?: ReactNode;
}

/** What stands where the list would be for a person who has nothing to list. */
export function EmptyPanel({ title, text, hadFocus, children }: EmptyPanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // only a focus that went with what was removed: one the person has since put somewhere stays there
    if (hadFocus.current && (document.activeElement === null || document.activeElement === document.body)) panel.current?.focus();
  }, [hadFocus]);
  return (
    <div ref={panel} tabIndex={-1} className="investigations-nothing">
      <h2>{title}</h2>
      <p>{text}</p>
      {children}
    </div>
  );
}
