import { useId } from 'react';

type Tone = 'neutral' | 'amber' | 'red';

interface BannerAction {
  readonly label: string;
  readonly onPress: () => void;
}

function Action({ action }: { readonly action: BannerAction | undefined }) {
  return action === undefined ? null : (
    <button type="button" className="link-button" onClick={action.onPress}>
      {action.label}
    </button>
  );
}

/** A failure in the panel: an alert named by its one line, which can take the focus. */
export function AgentAlert({ tone, text, action }: { readonly tone: Tone; readonly text: string; readonly action?: BannerAction }) {
  const titleId = useId();
  return (
    <section role="alert" aria-labelledby={titleId} className={`agent-banner agent-banner-${tone}`}>
      <h3 id={titleId} tabIndex={-1} className="agent-banner-text">
        {text}
      </h3>
      <Action action={action} />
    </section>
  );
}

/** A notice that is not a failure: read out politely, never as an alert. */
export function AgentNotice({ text }: { readonly text: string }) {
  return (
    <div role="status" className="agent-banner agent-banner-neutral">
      <span>{text}</span>
    </div>
  );
}
