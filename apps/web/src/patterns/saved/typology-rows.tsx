import { useCallback, useEffect, useId, useState } from 'react';
import { usePatternRoleWhenProvided } from '../../shell/shell-data.js';
import { patternDefinitionSchema, type BuiltInDefinition } from '@neburyx/contracts';
import type { ApiClient } from '../../api/client.js';
import { accentPhrases } from '../accent-phrases.js';
import { extensionTags, failureView, holdsMaskedProblem, maskedPropertiesOf, maskedReason, problemText } from '../copy.js';
import { useClientState } from '../../state/context.js';
import { useStoreSelector } from '../../state/store.js';
import { usePatternPreview } from '../run/use-preview.js';
import { HeldUnavailable } from '../../access/held-notice.js';
import { RowMenu } from './row-menu.js';
import { SAVED_COPY } from './saved-copy.js';
import { UiIcon } from '../../shell/ui-icon.js';
import { AfterQuiet } from '../../waiting.js';

export interface TypologyActions {
  readonly run: (item: BuiltInDefinition) => void;
  readonly copy: (item: BuiltInDefinition) => void;
}

interface Props {
  readonly items: readonly BuiltInDefinition[];
  readonly client: ApiClient;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly mask: boolean;
  readonly actions: TypologyActions;
}

export function TypologyRows({ items, client, sourceId, sourceName, mask, actions }: Props) {
  return (
    <ul className="pattern-rows">
      {items.map((item) => (
        <TypologyRow key={item.id} item={item} client={client} sourceId={sourceId} sourceName={sourceName} mask={mask} actions={actions} />
      ))}
    </ul>
  );
}

function TypologyRow({ item, client, sourceId, sourceName, mask, actions }: Omit<Props, 'items'> & { readonly item: BuiltInDefinition }) {
  const [open, setOpen] = useState(false);
  // learned from the words the server gave when the row was opened, and kept after the row is closed, for the masking it was asked under
  const [refusedUnder, setRefusedUnder] = useState<boolean | undefined>(undefined);
  const refused = refusedUnder === mask;
  const learnRefusal = useCallback((is: boolean) => setRefusedUnder(is ? mask : undefined), [mask]);
  const panelId = useId();
  const role = usePatternRoleWhenProvided();
  return (
    <li className="pattern-row">
      <div className="pattern-row-head">
        <button type="button" className="pattern-row-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          <UiIcon name={open ? 'triangle-down' : 'triangle-right'} />
          <span className="pattern-row-name">{item.name}</span>
        </button>
        {item.tag === undefined ? null : <span className="pattern-row-badge pattern-row-tag">{item.tag}</span>}
        <span className="pattern-row-end">
          <button type="button" className="primary" aria-label={`${SAVED_COPY.run} ${item.name}`} disabled={refused} aria-describedby={refused ? panelId : undefined} onClick={() => actions.run(item)}>
            {SAVED_COPY.run}
          </button>
          <RowMenu
            name={item.name}
            items={[
              { key: 'run', label: SAVED_COPY.run, onChoose: () => actions.run(item), ...(refused ? { inert: SAVED_COPY.typologyMasked } : {}) },
              ...(role === 'writer' ? [{ key: 'copy', label: SAVED_COPY.copy, onChoose: () => actions.copy(item) }] : []),
              ...(role === 'viewer' ? [{ key: 'copy', label: SAVED_COPY.copy, onChoose: () => undefined, inert: SAVED_COPY.notForViewers, muted: true, inline: true }] : []),
            ]}
          />
        </span>
      </div>
      {item.description === undefined ? null : <p className="search-panel-note">{item.description}</p>}
      <div id={panelId} hidden={!open}>
        {open ? <TypologyWords key={String(mask)} item={item} client={client} sourceId={sourceId} sourceName={sourceName} mask={mask} onRefused={learnRefusal} /> : null}
      </div>
    </li>
  );
}

const withoutStepNumber = (text: string): string => text.replace(/^Step \d+: /, '');

function TypologyWords({ item, client, sourceId, sourceName, mask, onRefused }: Omit<Props, 'items' | 'actions'> & { readonly item: BuiltInDefinition; readonly onRefused: (refused: boolean) => void }) {
  const parsed = patternDefinitionSchema.safeParse(item.definition);
  const definition = parsed.success ? parsed.data : undefined;
  const preview = usePatternPreview(client, sourceId, mask, definition, definition === undefined ? undefined : JSON.stringify(definition));
  const state = preview.state;
  const locked = useStoreSelector(useClientState().maskLocked, (held) => held);
  // only an answer of the source says anything: asking, and an ask that failed, leave what was learned
  const answered = state.kind === 'ready' || state.kind === 'invalid';
  const refused = state.kind === 'invalid' && holdsMaskedProblem(state.problems);
  useEffect(() => {
    if (answered) onRefused(refused);
  }, [answered, refused, onRefused]);
  if (definition === undefined) return <p className="patterns-error">{SAVED_COPY.typologyFailed}</p>;
  if (state.kind === 'none' || state.kind === 'loading' || state.kind === 'checking') {
    const loading = (
      <p className="search-panel-note" role="status">
        {SAVED_COPY.typologyLoading}
      </p>
    );
    return state.kind === 'checking' ? <AfterQuiet>{loading}</AfterQuiet> : loading;
  }
  if (state.kind === 'covered') return <HeldUnavailable onRetry={preview.retry} />;
  const masked = state.kind === 'invalid' ? maskedPropertiesOf(state.problems) : undefined;
  if (masked !== undefined) {
    return (
      <div className="patterns-state patterns-masked" role="alert">
        {masked.map((property) => (
          <p key={property}>{maskedReason(property, locked).replace(/^./u, (first) => first.toUpperCase())} This pattern cannot be run.</p>
        ))}
      </div>
    );
  }
  if (state.kind === 'failed' || state.kind === 'invalid') {
    return (
      <div className="patterns-state" role="alert">
        <p>{SAVED_COPY.typologyFailed}</p>
        {state.kind === 'failed' ? <p>{failureView(state.failure, sourceName).text}</p> : state.problems.map((problem, index) => <p key={`${problem.code}-${index}`}>{problemText(problem, locked)}</p>)}
        <button type="button" className="secondary" onClick={preview.retry}>
          {SAVED_COPY.tryAgain}
        </button>
      </div>
    );
  }
  const tags = [...new Set(definition.steps.flatMap((step) => extensionTags(step, ', ')))];
  return (
    <section className="pattern-typology-words" aria-label={`${item.name}: ${SAVED_COPY.stepsInWords}`}>
      <h5 className="supernode-label">{SAVED_COPY.stepsInWords}</h5>
      <ol className="pattern-typology-steps">
        <li>{state.preview.start.text}</li>
        {state.preview.steps.map((entry, index) => (
          <li key={index}>
            {accentPhrases(withoutStepNumber(entry.text), [entry.fan?.text ?? '', entry.timeOrder?.text ?? '', entry.closesAtAnchor?.text ?? ''])}
            {entry.conditions.map((condition, row) => (
              <span className="pattern-typology-sub" key={row}>
                {condition.text}
              </span>
            ))}
            {entry.window === undefined ? null : <span className="pattern-typology-sub">{entry.window.text}</span>}
          </li>
        ))}
      </ol>
      {tags.length === 0 ? null : (
        <p className="pattern-typology-tags">
          {tags.map((tag) => (
            <span className="pattern-chip pattern-chip-node" key={tag}>
              {tag}
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
