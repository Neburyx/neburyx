import { useId, type ComponentProps } from 'react';
import type { ReactNode } from 'react';
import { BrandMark } from '../shell/brand-mark.js';
import { AUTH_COPY } from './copy.js';
import { ConnectedData } from './connected-data.js';

/** The layout of every page a person sees before they have a session: the product statement on the left and one panel on the right. */
export function AuthPage({ organization, syntheticData = false, wide = false, fromTop = false, children }: { readonly organization?: string | undefined; readonly syntheticData?: boolean; readonly wide?: boolean; readonly fromTop?: boolean; readonly children: ReactNode }) {
  return (
    <div className="auth-page">
      <aside className="auth-statement">
        <p className="auth-brand">
          <BrandMark />
          <span>{AUTH_COPY.product}</span>
        </p>
        <div className="auth-statement-body">
          <p className="auth-headline">{AUTH_COPY.headline}</p>
          <ConnectedData />
          <p className="auth-summary">{AUTH_COPY.summary}</p>
        </div>
        <p className="auth-footnote">{AUTH_COPY.readOnly}</p>
      </aside>
      <main className={fromTop ? 'auth-side auth-side-from-top' : 'auth-side'}>
        <div className={wide ? 'auth-panel auth-panel-wide' : 'auth-panel'}>
          <p className="auth-brand auth-brand-panel">
            <BrandMark />
            <span>{AUTH_COPY.product}</span>
          </p>
          {organization === undefined && !syntheticData ? null : (
            <div className="auth-organization">
              {organization === undefined ? null : (
                <>
                  <p className="auth-caption">{AUTH_COPY.organization}</p>
                  <p className="auth-organization-name">{organization}</p>
                </>
              )}
              {syntheticData ? <SyntheticBadge /> : null}
            </div>
          )}
          {children}
        </div>
      </main>
    </div>
  );
}

/** The page of a sign-in that is not the product's front door: one card on a plain ground, with no statement beside it. */
export function PlainPage({ children }: { readonly children: ReactNode }) {
  return (
    <main className="auth-plain">
      <div className="auth-plain-card">{children}</div>
    </main>
  );
}

/** Says that everything shown here is synthetic. It sits under the organization. */
export function SyntheticBadge() {
  return <p className="badge auth-badge">{AUTH_COPY.syntheticData}</p>;
}

/** A refusal or a failure of the form as a whole. The region is always there, so what appears in it is announced. */
export function AuthFailure({ text }: { readonly text: string | undefined }) {
  return (
    <div className="auth-live" role="alert">
      {text === undefined ? null : <p className="auth-failure">{text}</p>}
    </div>
  );
}

/** Something to know before using the form, which is not a failure. */
export function AuthNotice({ id, title, text }: { readonly id: string; readonly title: string; readonly text: string }) {
  return (
    <div className="auth-notice" id={id} role="status">
      <p className="auth-notice-title">{title}</p>
      <p>{text}</p>
    </div>
  );
}

export interface AuthFieldProps extends ComponentProps<'input'> {
  readonly label: string;
  /** What is wrong with what was typed here; it is said under the field, and the field is marked. */
  readonly error?: string | undefined;
}

export function AuthField({ label, error, 'aria-describedby': describedBy, 'aria-invalid': invalid, ...input }: AuthFieldProps) {
  const id = useId();
  const errorId = `${id}error`;
  return (
    <div className="auth-field">
      <label className="auth-label" htmlFor={id}>
        {label}
      </label>
      <input {...input} id={id} aria-describedby={[describedBy, error === undefined ? undefined : errorId].filter(Boolean).join(' ') || undefined} aria-invalid={error === undefined ? invalid : true} />
      <FieldError id={errorId} text={error} />
    </div>
  );
}

export function FieldError({ id, text }: { readonly id: string; readonly text: string | undefined }) {
  // the line is always there, so what appears in it is announced wherever focus is
  return (
    <p className="auth-field-error" id={id} aria-live="polite">
      {text}
    </p>
  );
}
