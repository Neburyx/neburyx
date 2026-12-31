import './changed-elsewhere.css';

interface Props {
  /** The page's own class, which places the notice on that page. */
  readonly className: string;
  /** What someone else changed, and what becomes of the person's own unsaved work. */
  readonly text: string;
  readonly onReload: () => void;
  /** Reload cannot be pressed. */
  readonly disabled?: boolean;
  /** Reload is busy: it keeps the focus, and says so to assistive technology. */
  readonly ariaDisabled?: boolean;
}

/** The console's notice for a save that came second: someone else's is stored, and Reload shows it. */
export function ChangedElsewhere({ className, text, onReload, disabled, ariaDisabled }: Props) {
  return (
    <div className={`changed-elsewhere ${className}`} role="alert">
      <strong>Changed elsewhere</strong>
      <p>{text}</p>
      <button type="button" className="primary" disabled={disabled} aria-disabled={ariaDisabled} onClick={onReload}>
        Reload
      </button>
    </div>
  );
}
