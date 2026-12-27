import { useEffect, useMemo, useRef } from 'react';
import type { PatternRunOk, SourceProfile, TemplateListResponse, TemplateRunOk } from '@neburyx/contracts';
import type { ApiClient } from '../../api/client.js';
import { heavyDecisionOfRun } from '../../api/heavy-estimate.js';
import { continueWith } from '../../banner/copy.js';
import { heavyHeadline, heavyLine } from '../../banner/heavy-banner.js';
import { usePatternRoleWhenProvided } from '../../shell/shell-data.js';
import { useStoreSelector } from '../../state/store.js';
import { elementKey } from '../../state/keys.js';
import { RUN_COPY, runFailureView } from '../run/run-copy.js';
import { OutOfDate } from '../run/state-views.js';
import { useAddResult } from '../run/use-add-result.js';
import { useStartEntity } from '../run/use-start-entity.js';
import { PATTERNS_COPY, timeoutLabel } from '../copy.js';
import { PatternResult } from '../pattern-result.js';
import { RunFailure } from '../run-failure.js';
import { StartEntityField } from '../start-entity.js';
import { SAVED_COPY } from './saved-copy.js';
import { useOversightShown } from '../../workspace/oversight-lock.js';
import { OversightSaveOff, ViewerSaveOff } from './viewer-save-off.js';
import { labelOf } from '../form-model.js';
import { definitionStartType, type ReadablePattern } from './saved-model.js';
import type { SavedAsk, SavedRunStore, SavedRunView, SavedStop } from './saved-run-store.js';
import { useRunOnScreen } from '../../access/use-run-on-screen.js';
import { ClearedLine, HeldUnavailable, clearedLine, HeldNotice, HeldChecking } from '../../access/held-notice.js';
import { useClientStateWhenProvided } from '../../state/context.js';

/** The type of entity a saved pattern starts from: its definition's start type, or the type its built-in pattern is bound to. */
function startTypeOf(item: ReadablePattern, presets: TemplateListResponse['presets'] | undefined): string | undefined {
  return item.kind === 'definition' ? definitionStartType(item.definition) : presets?.find((preset) => preset.id === item.presetId)?.bind.anchor;
}

interface Props {
  readonly client: ApiClient;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly mask: boolean;
  readonly store: SavedRunStore;
  /** The saved run of a built-in pattern. */
  readonly target: ReadablePattern;
  readonly presets: TemplateListResponse['presets'] | undefined;
  readonly profile: SourceProfile | undefined;
  readonly timeoutMs: number | undefined;
  readonly onBack: () => void;
  /** The list is out of date: the pattern cannot run now, or is gone. */
  readonly onStale: () => void;
  /** A result moved the last run of the pattern. */
  readonly onRan: (id: string) => void;
}

const heavyParts = (answer: SavedStop): { readonly headline: string; readonly line: string; readonly limit: number } | undefined => {
  if ('continueLimit' in answer) {
    return { headline: heavyHeadline({ value: answer.estimate.value ?? answer.threshold, quality: 'lowerBound' }, answer.threshold), line: heavyLine(answer.continueLimit), limit: answer.continueLimit };
  }
  const decision = heavyDecisionOfRun(answer);
  return decision.kind === 'heavy' ? { headline: heavyHeadline(decision.estimate, decision.threshold), line: heavyLine(decision.pageSize), limit: decision.pageSize } : undefined;
};

/**
 * The saved run of a built-in pattern, in the run view of the panel: it answers as the built-in form does, with the starting entity when the pattern asks for it, Run, running, cancelled, a failure, the heavy stop, the earlier result and
 * Add to graph. A saved pattern built in the app runs through the screens of `RunFlow` instead.
 */
export function SavedPresetRun({ client, sourceId, sourceName, mask, store, target, presets, profile, timeoutMs, onBack, onStale, onRan }: Props) {
  const view: SavedRunView = useStoreSelector(store, (current) => current);
  const role = usePatternRoleWhenProvided();
  const oversight = useOversightShown();
  const startType = startTypeOf(target, presets);
  const start = useStartEntity(startType);
  const asks = target.askForStartingEntity;
  const anchor = start.anchor === undefined ? undefined : { entityType: start.anchor.ref.entityType, stableId: start.anchor.ref.stableId };

  const state = useClientStateWhenProvided();
  const kept = useRunOnScreen<PatternRunOk | TemplateRunOk, SavedStop>(state, { made: view.running ? view.made : undefined, result: view.result?.answer.held, heavy: view.heavy, other: view.result !== undefined && view.result.ask.id !== target.id, drop: store.clear });
  const kind = view.result?.answer.kind;
  const shown = kept.result === undefined || kind === undefined ? undefined : ({ kind, answer: kept.result } as { readonly kind: 'pattern'; readonly answer: PatternRunOk } | { readonly kind: 'template'; readonly answer: TemplateRunOk });
  const addable = useMemo(() => (shown === undefined ? undefined : { nodes: shown.answer.nodes, edges: shown.answer.edges }), [shown]);
  const { add, added } = useAddResult(sourceId, addable, view.running, 'saved', mask, (effect) => kept.use(effect));
  const failure = view.failure === undefined ? undefined : runFailureView(view.failure, sourceName);
  const heavy = kept.heavy === undefined ? undefined : heavyParts(kept.heavy);
  const unavailable = view.unavailable !== undefined && view.unavailable.id === target.id ? view.unavailable.answer : undefined;
  const reasons = unavailable?.reasons ?? (target.availability.status === 'unavailable' ? target.availability.reasons : undefined);
  const press = (ask: SavedAsk): void => store.run(ask);
  const nameOf = (type: string | undefined): string => (type === undefined ? '' : (profile?.entityTypes.find((candidate) => candidate.type === type)?.displayName ?? type));
  const startPreset = target.kind === 'preset-run' ? presets?.find((preset) => preset.id === target.presetId) : undefined;
  const startLabel = startPreset === undefined ? nameOf(startType) : labelOf(startPreset, 'anchor');
  const stale = useRef(onStale);
  stale.current = onStale;
  const ran = useRef(onRan);
  ran.current = onRan;
  useEffect(() => {
    if (view.unavailable !== undefined || view.failure?.code === 'NOT_FOUND') stale.current();
  }, [view.unavailable, view.failure]);
  useEffect(() => {
    if (view.result !== undefined) ran.current(view.result.ask.id);
  }, [view.result]);

  return (
    <section className="pattern-saved-run" aria-label={`${SAVED_COPY.run}: ${target.name}`}>
      <div className="patterns-actions">
        <button type="button" className="secondary" onClick={onBack}>
          {PATTERNS_COPY.backToList}
        </button>
      </div>
      {kept.cleared === undefined ? null : <ClearedLine text={clearedLine(kept.cleared)} />}
      {kept.failed ? <HeldNotice why="unchecked" onRetry={kept.retry} /> : kept.unchecked ? <HeldUnavailable onRetry={kept.retry} /> : kept.checking ? <HeldChecking /> : null}
      {reasons !== undefined ? <OutOfDate reasons={reasons} offer={undefined} onChange={onBack} onCopyAndChange={onBack} /> : null}
      {asks && startType !== undefined && reasons === undefined ? (
        <>
          <StartEntityField
            client={client}
            sourceId={sourceId}
            mask={mask}
            label={startLabel}
            entityType={startType}
            candidates={start.candidates}
            chosenKey={start.anchor === undefined ? undefined : elementKey(start.anchor.ref)}
            onChoose={start.choose}
            selectRef={null}
            id="pattern-saved-start"
          />
          <div className="patterns-actions">
            <button type="button" className="primary" disabled={anchor === undefined || view.running} onClick={() => anchor !== undefined && press({ id: target.id, kind: target.kind, anchor })}>
              {RUN_COPY.run}
            </button>
          </div>
          {anchor === undefined ? <p className="search-panel-note">{SAVED_COPY.runFirst}</p> : null}
        </>
      ) : null}
      {view.running ? (
        <div className="patterns-state" role="status">
          <p>{`Running${timeoutMs === undefined ? '' : ` · ${timeoutLabel(timeoutMs)}`}`}</p>
          <button type="button" className="secondary" onClick={store.cancel}>
            {PATTERNS_COPY.cancel}
          </button>
        </div>
      ) : null}
      {view.cancelled ? (
        <div className="patterns-state" role="status">
          <p>{PATTERNS_COPY.cancelled}</p>
          {view.ask === undefined ? null : (
            <button type="button" className="secondary" onClick={() => view.ask !== undefined && press(view.ask)}>
              {PATTERNS_COPY.runAgain}
            </button>
          )}
        </div>
      ) : null}
      {failure === undefined || view.failure === undefined ? null : <RunFailure key={view.failure.code} failure={failure} canRetry={view.ask !== undefined && failure.action !== undefined} onRetry={() => view.ask !== undefined && press(view.ask)} />}
      {heavy === undefined || view.ask === undefined ? null : (
        <div className="patterns-state" data-tone="warning" role="alert">
          <p>{heavy.headline}</p>
          <p>{heavy.line}</p>
          <div className="patterns-actions">
            <button type="button" className="secondary" onClick={store.clear}>
              {PATTERNS_COPY.refine}
            </button>
            <button type="button" className="primary" onClick={() => view.ask !== undefined && press({ ...view.ask, continue: { limit: heavy.limit } })}>
              {continueWith(heavy.limit)}
            </button>
          </div>
        </div>
      )}
      {shown !== undefined && (view.failure !== undefined || view.cancelled || heavy !== undefined || unavailable !== undefined) ? (
        <p className="search-panel-note" role="status">
          {PATTERNS_COPY.earlierResult}
        </p>
      ) : null}
      {shown === undefined || shown.kind !== 'template' ? null : (
        <PatternResult
          result={shown.answer}
          checked={kept.checked}
          elapsedMs={view.result?.elapsedMs}
          matchHeading={nameOf(shown.answer.matchIds[0]?.entityType) || PATTERNS_COPY.matchHeading}
          sharedHeading={shown.answer.links !== undefined ? PATTERNS_COPY.reachedHeading : `Shared ${nameOf(presets?.find((preset) => target.kind === 'preset-run' && preset.id === target.presetId)?.bind.attribute).toLowerCase() || 'attribute'}`}
          {...(add === undefined ? {} : { add })}
          {...(added === undefined ? {} : { added })}
        />
      )}
      {shown === undefined ? null : oversight ? <OversightSaveOff /> : role === 'viewer' ? <ViewerSaveOff /> : null}
    </section>
  );
}
