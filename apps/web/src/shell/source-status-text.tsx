import { reasonBesideState, type CurrentSource } from './current-source.js';

/** The words of the status of the source after its dot, as its tip reads them: its alias, read-only and its state, and with `reason` the reason of the state too. */
export function sourceStatusOf(current: CurrentSource, reason = true): string {
  switch (current.kind) {
    case 'none':
      return 'No source connected';
    case 'only':
    case 'bound':
      return `${current.source.alias}${READ_ONLY}${stateOf(current.source.state)}${reasonOf(!reason ? null : reasonBesideState(current.source))}`;
    case 'bound-unknown':
      return `${current.sourceId}${READ_ONLY}${stateOf('unknown')}`;
    case 'summary':
      return `${current.total} sources · ${current.connected} connected`;
    default: {
      const unreachable: never = current;
      return unreachable;
    }
  }
}

const READ_ONLY = ' · read-only';

function stateOf(state: string): string {
  return ` · ${state}`;
}

function reasonOf(reason: string | null): string {
  return reason === null ? '' : ` · ${reason}`;
}

/** A source's dot, alias, read-only, state and reason, in parts that a narrow header can let go of one by one: the end of the reason first, then the state, then the end of the alias. "connected" alone is held only where there is room to spare. */
function SourceParts({ alias, state, reason }: { readonly alias: string; readonly state: string; readonly reason: string }) {
  const stateClass = state === stateOf('connected') ? 'source-status-state source-status-connected' : 'source-status-state';
  return (
    <p>
      <span className="source-status-place">
        <span aria-hidden="true">● </span>
        <span className="source-status-name">
          <span className="source-status-name-text">{alias}</span>
        </span>
        <span className="source-status-access">{READ_ONLY}</span>
      </span>
      <span className={stateClass}>{state}</span>
      {reason === '' ? null : <span className="source-status-reason">{reason}</span>}
    </p>
  );
}

/**
 * The status of the source: its alias, read-only and its state, and with `reason` (the default) the reason of the state too; the sidebar leaves it out, the Sources page and the workspace header hold it.
 * With `parts`, as the workspace header asks, a source's line is in parts it can let go of one by one.
 */
export function SourceStatusText({ current, reason = true, parts = false }: { readonly current: CurrentSource; readonly reason?: boolean; readonly parts?: boolean }) {
  switch (current.kind) {
    case 'none':
    case 'summary':
      return <p>{sourceStatusOf(current)}</p>;
    case 'only':
    case 'bound':
    case 'bound-unknown': {
      const alias = current.kind === 'bound-unknown' ? current.sourceId : current.source.alias;
      const state = stateOf(current.kind === 'bound-unknown' ? 'unknown' : current.source.state);
      const because = current.kind === 'bound-unknown' ? '' : reasonOf(!reason ? null : reasonBesideState(current.source));
      return parts ? (
        <SourceParts alias={alias} state={state} reason={because} />
      ) : (
        <p>
          <span aria-hidden="true">● </span>
          {`${alias}${READ_ONLY}${state}${because}`}
        </p>
      );
    }
    default: {
      const unreachable: never = current;
      return unreachable;
    }
  }
}
