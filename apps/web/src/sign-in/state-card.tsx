import type { ReactNode } from 'react';
import { UiIcon } from '../shell/ui-icon.js';
import type { UiIconName } from '../shell/ui-icon-shapes.js';

/** A state of sign-in that takes the place of the form: what it is called, what happened and what can be done. */
export function SignInState({ icon, chip, title, text, children }: { readonly icon: UiIconName; readonly chip: string; readonly title: string; readonly text: string; readonly children: ReactNode }) {
  return (
    <div className="auth-state">
      <p className="auth-chip">
        <UiIcon name={icon} />
        {chip}
      </p>
      <h1 className="auth-state-title">{title}</h1>
      <p className="auth-state-text">{text}</p>
      {children}
    </div>
  );
}
