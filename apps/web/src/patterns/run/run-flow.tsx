import { shownTitleOf } from '../../cut/cut-label.js';
import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { GraphNode, PatternDefinition, SavedPattern, SourceProfile } from '@neburyx/contracts';
import type { ApiClient } from '../../api/client.js';
import { OversightLocked, useOversightShown } from '../../workspace/oversight-lock.js';
import { usePatternRoleWhenProvided } from '../../shell/shell-data.js';
import { useClientState, useLoadedGraph, useVisibleGraph } from '../../state/context.js';
import { edgeKey, elementKey } from '../../state/keys.js';
import { partitionEdges } from '../../state/loaded-graph.js';
import { useStoreSelector } from '../../state/store.js';
import { useEvidenceHandle } from '../evidence-handle.js';
import { RunFailure } from '../run-failure.js';
import { SavePatternDialog, type SaveMode } from '../saved/save-dialog.js';
import { SAVED_COPY } from '../saved/saved-copy.js';
import type { ReadablePattern } from '../saved/saved-model.js';
import { savedRunRequest } from '../saved/saved-run-store.js';
import type { Notice } from '../saved/use-row-actions.js';
import { PATTERNS_COPY, holdsMaskedProblem, maskedPropertiesOf } from '../copy.js';
import { holdsWithheld, withheldBy } from '../builder/from-definition.js';
import { ChangeDialog } from './change-shared-dialog.js';
import { createDefinitionRunStore, definitionRunRequest, type DefinitionAsk } from './definition-run-store.js';
import { HeavyScreen } from './heavy-screen.js';
import { PreviewScreen } from './preview-screen.js';
import { RUN_COPY, startingFromLine } from './run-copy.js';
import { maskedConditionOf, runFailureView } from './run-copy.js';
import { ResultScreen } from './result-screen.js';
import { RunningScreen } from './running-screen.js';
import { OutOfDate } from './state-views.js';
import { useChangeFlow } from './use-change-flow.js';
import { useAddMatches } from './use-add-matches.js';
import { usePatternPreview } from './use-preview.js';
import { useStartEntity } from './use-start-entity.js';
import { askedOnce } from '../../access/held-access.js';
import { namedRefs } from '../../access/check-refs.js';
import { useHeldItem } from '../../access/use-held-item.js';
import { ClearedLine, HeldUnavailable, clearedLine, HeldNotice } from '../../access/held-notice.js';

/** What the panel writes under its own heading while a screen of the run shows. */
export interface RunHeader {
  readonly title: string;
  readonly subtitle: string;
}

/** What the run lane's view of a finished draft is given: the seam between the editor and the run (see the feature's README). */
export interface RunFlowProps {
  readonly client: ApiClient;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly mask: boolean;
  readonly profile: SourceProfile;
  readonly definition: PatternDefinition;
  /** The saved pattern opened for a change, whole, so that a save can name its id and version. */
  readonly editing: ReadablePattern | undefined;
  /** Whether the draft of a change differs from the pattern as saved, which the heading says. */
  readonly changed?: boolean;
  /** Back to the editor, to the same draft. */
  readonly onEdit: () => void;
  readonly onSaved: (notice: Notice, mode: SaveMode, saved?: SavedPattern) => void;
  /** A save of a change found the list out of date (the pattern changed or went): the panel reads it again. */
  readonly onStale?: () => void;
  /** Set when the run is of a saved pattern built in the app: the pattern runs through its own route, and what only a saved pattern has (the way back, the out-of-date screen) is drawn. */
  readonly saved?: SavedRun;
  /** Set when the run is of a built-in definition of the mapping: nothing of it is stored, Copy to builder opens a copy in the builder, and the way back to the list is drawn. */
  readonly builtIn?: { readonly name: string; readonly onBack: () => void };
  /** Tells the panel what its heading and the line under it say for the screen that shows. */
  readonly onHeader: (header: RunHeader) => void;
  /** Closes the panel. */
  readonly close: () => void;
  /** What Escape does: cancel a run on its way, otherwise close. */
  readonly escape: MutableRefObject<() => void>;
}

/** What the run view of a saved pattern is given besides the screens of a built one. */
interface SavedRun {
  readonly item: ReadablePattern;
  readonly onBack: () => void;
  /** The list is out of date: the pattern is gone or cannot run any more. */
  readonly onStale: () => void;
  /** A run gave its result: the pattern's last run moves. */
  readonly onRan: (id: string) => void;
  /** Change pattern, for the person's own pattern. */
  readonly onChangePattern: () => void;
  /** Copy and change, for another person's shared pattern. */
  readonly onCopyAndChange: () => void;
}

type Stage = 'preview' | 'run';

const entityKeysOf = (answer: { readonly matches: readonly { readonly match: GraphNode['ref']; readonly through: readonly (GraphNode['ref'] | null)[]; readonly relationships: readonly { readonly from: GraphNode['ref'] | null; readonly to: GraphNode['ref'] | null }[] }[] }): string[] =>
  answer.matches.flatMap((match) => [match.match, ...match.through, ...match.relationships.flatMap((hop) => [hop.from, hop.to])].flatMap((ref) => (ref === null ? [] : [elementKey(ref)])));

/** The preview, the choice of where to start, the run and what it gives: running, cancelled, refused, the heavy stop, and the result with its pages and Add to graph. It never edits the draft. */
export function RunFlow({ client, sourceId, sourceName, mask, profile, definition, editing, changed, onEdit, onSaved, onStale, saved, builtIn, onHeader, close, escape }: RunFlowProps) {
  const state = useClientState();
  const maskLocked = useStoreSelector(state.maskLocked, (held) => held);
  const loaded = useLoadedGraph();
  const role = usePatternRoleWhenProvided();
  const oversight = useOversightShown();
  const roleLine = useId();
  const visible = useVisibleGraph();
  const evidence = useEvidenceHandle();
  const key = useMemo(() => JSON.stringify(definition), [definition]);
  const savedId = saved?.item.id;
  const store = useMemo(() => createDefinitionRunStore(savedId === undefined ? definitionRunRequest(client, sourceId, mask) : savedRunRequest(client, sourceId, savedId, mask), () => askedOnce(state, sourceId)), [client, sourceId, mask, savedId, state]);
  useEffect(() => () => store.dispose(), [store]);
  const run = useStoreSelector(store, (view) => view);
  // what a run left, or is waiting for, is dropped once the source allows the person something else
  const kept = useHeldItem(state, run.result !== undefined || run.heavy !== undefined || run.running ? run.made : undefined, () => {
    store.reset();
    setStage('preview');
  }, { result: run.result?.answer, heavy: run.heavy, mask, refs: () => namedRefs(run.result?.answer) });
  const listedReasons = saved?.item.availability.status === 'unavailable' ? saved.item.availability.reasons : undefined;
  const reasons = run.unavailable?.reasons ?? listedReasons;
  // a stored value the person was not given cannot be put into words; the run of the stored pattern names it by id and stays on
  const valueHidden = saved !== undefined && !mask && state.maskRuleOf(sourceId) !== undefined && holdsWithheld(definition, withheldBy(profile));
  const preview = usePatternPreview(client, sourceId, mask, definition, reasons === undefined && !valueHidden ? key : undefined);
  const start = useStartEntity(definition.anchorType);
  const [stage, setStage] = useState<Stage>('preview');
  const [from, setFrom] = useState<GraphNode | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  // the name the pattern was saved under from this view, so that the heading says it
  const [savedName, setSavedName] = useState<string | undefined>(undefined);
  const holds = saved !== undefined && !saved.item.askForStartingEntity && listedReasons === undefined;
  useEffect(() => {
    // a saved pattern that holds its starting entity runs at once, with no entity sent
    if (!holds) return;
    setStage('run');
    store.run({ definition });
  }, [store]);
  const unlisted = saved === undefined ? undefined : saved.item.anchor;
  const heldNode = useMemo(() => (unlisted === null || unlisted === undefined ? undefined : loaded.nodes.find((node) => node.ref.entityType === unlisted.entityType && node.ref.stableId === unlisted.stableId)), [loaded, unlisted]);

  const nameOf = (type: string): string => profile.entityTypes.find((candidate) => candidate.type === type)?.displayName ?? type;
  const typeName = nameOf(definition.anchorType);
  const showIds = !mask;
  // the stored ID of a keyed type is a token, never shown
  const keyedStart = profile.entityTypes.find((candidate) => candidate.type === definition.anchorType)?.keyed === true;
  const heldRun = holds && from === undefined && run.ask?.anchor === undefined;
  const startedFrom = from ?? (heldRun ? heldNode : start.anchor);
  const startName = shownTitleOf(startedFrom) ?? (heldRun && unlisted !== null && unlisted !== undefined ? (showIds && !keyedStart ? unlisted.stableId : typeName) : '');
  const refused = run.failure !== undefined && run.ask?.cursor === undefined;
  const reading = run.running && run.ask?.cursor !== undefined;
  const screen: 'preview' | 'running' | 'heavy' | 'result' | 'outOfDate' =
    reasons !== undefined ? 'outOfDate' : stage === 'preview' ? 'preview' : run.running && !reading ? 'running' : run.cancelled || refused ? 'preview' : run.heavy !== undefined ? 'heavy' : run.result !== undefined ? 'result' : 'preview';

  const press = (ask?: DefinitionAsk): void => {
    const anchor = start.anchor;
    if (ask !== undefined) {
      setStage('run');
      store.run(ask);
      return;
    }
    if ((preview.state.kind !== 'ready' && !valueHidden) || anchor === undefined) return;
    // the entity of the press is kept, so that a selection the run itself changes does not move the start
    start.choose(anchor);
    setFrom(anchor);
    setStage('run');
    store.run({ definition, anchor: { entityType: anchor.ref.entityType, stableId: anchor.ref.stableId } });
  };
  const staleRef = useRef(saved?.onStale);
  staleRef.current = saved?.onStale;
  const ranRef = useRef(saved?.onRan);
  ranRef.current = saved?.onRan;
  useEffect(() => {
    // an answer that says the pattern cannot run, or that it is gone, means the list was out of date; the run view stays on screen while the list is read again
    if (run.unavailable !== undefined || run.failure?.code === 'NOT_FOUND') staleRef.current?.();
  }, [run.unavailable, run.failure]);
  const firstAsk = run.result?.ask;
  useEffect(() => {
    if (firstAsk !== undefined && savedId !== undefined) ranRef.current?.(savedId);
  }, [firstAsk, savedId]);
  const back = (): void => {
    store.reset();
    setStage('preview');
  };

  useEffect(() => {
    escape.current = run.running ? store.cancel : close;
    return () => {
      escape.current = close;
    };
  }, [escape, close, store, run.running]);

  const noticeBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // after Cancel the focus is on Run again, and after a refusal on Try again, or on the sentence when there is no action to take yet
    const box = noticeBox.current;
    if (box === null || (!run.cancelled && run.failure === undefined)) return;
    const button = box.querySelector<HTMLElement>('button:not([disabled])');
    const target = button ?? box.querySelector<HTMLElement>('p');
    if (button === null && target !== null) target.tabIndex = -1;
    target?.focus();
  }, [run.cancelled, run.failure]);

  const builtInName = builtIn?.name;
  const base = saved?.item.name ?? builtInName ?? savedName ?? editing?.name;
  const named = base !== undefined && changed === true && saved === undefined ? `${base} · ${RUN_COPY.changesNotSaved}` : base;
  useEffect(() => {
    if (builtInName !== undefined) {
      onHeader({ title: builtInName, subtitle: screen === 'preview' || screen === 'running' || screen === 'outOfDate' ? RUN_COPY.builtInTitle : `${RUN_COPY.builtInTitle} · from ${startName}` });
      return;
    }
    const subtitle = screen === 'preview' || screen === 'running' || screen === 'outOfDate' ? (named ?? RUN_COPY.draft) : `${named ?? RUN_COPY.draftName} · from ${startName}`;
    onHeader({ title: screen === 'running' ? RUN_COPY.runningTitle : screen === 'heavy' ? RUN_COPY.pausedTitle : screen === 'result' ? RUN_COPY.resultTitle : screen === 'outOfDate' ? SAVED_COPY.unavailable : RUN_COPY.previewTitle, subtitle });
  }, [onHeader, screen, named, startName, builtInName]);

  const shown = screen === 'result' && !kept.hidden ? run.result?.answer : undefined;
  const add = useAddMatches(sourceId, shown, run.running, mask);
  const evidenceOpener =
    evidence === undefined || shown === undefined
      ? undefined
      : (reference: string): (() => void) | undefined => {
          const drawn = new Set(partitionEdges(visible).drawable.map((edge) => edgeKey(edge.ref)));
          const edge = shown.edges.find((candidate) => candidate.evidenceRefs.includes(reference) && drawn.has(edgeKey(candidate.ref)));
          return edge === undefined ? undefined : () => void evidence.open(edge.ref);
        };

  // the start entity is outlined on the canvas while the run is on its way, and the entities of the matches while a page of the result shows
  const outline = screen === 'running' && startedFrom !== undefined ? [elementKey(startedFrom.ref)] : shown === undefined ? undefined : entityKeysOf(shown);
  const outlineKey = outline === undefined ? undefined : JSON.stringify(outline);
  useEffect(() => {
    if (outline === undefined) return;
    const held = new Set(loaded.nodes.map((node) => elementKey(node.ref)));
    state.presentation.select(outline.filter((entry) => held.has(entry)));
  }, [outlineKey, state]);

  const anchorRef = startedFrom === undefined ? undefined : { entityType: startedFrom.ref.entityType, stableId: startedFrom.ref.stableId };
  const change = useChangeFlow({
    client,
    sourceId,
    item: editing,
    definition,
    anchor: anchorRef,
    onDone: (notice, item, savedPattern) => onSaved(notice, { kind: 'change', item }, savedPattern),
    onStale: () => onStale?.(),
  });
  const savable = saved === undefined && builtIn === undefined && savedName === undefined;
  const editOff = role !== 'writer';
  const viewerLine = role === 'viewer' ? roleLine : undefined;
  const offPatternSave = (label: string): React.ReactNode => (
    <div className="run-save">
      <button type="button" className="secondary" disabled aria-describedby={roleLine}>
        {label}
      </button>
    </div>
  );
  // a pattern refused for masking cannot be run or saved as it stands: the preview says so, or the run did
  const previewRefused = preview.state.kind === 'invalid' && maskedPropertiesOf(preview.state.problems) !== undefined;
  const runRefused = maskedConditionOf(run.failure);
  // any masked condition keeps it from being saved, whatever else is wrong with it, until a preview of this definition answers without one: asking again, or a failed ask, lifts nothing
  const previewHolds = preview.state.kind === 'invalid' && holdsMaskedProblem(preview.state.problems);
  const [heldKey, setHeldKey] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (previewHolds) {
      setHeldKey(key);
      // a dialog already open closes, and is not opened again when the refusal is lifted
      setSaving(false);
      change.cancel();
    } else if (preview.state.kind === 'ready') setHeldKey(undefined);
  }, [previewHolds, preview.state.kind, key]);
  const refusedForMask = previewHolds || heldKey === key || runRefused !== undefined;

  const lockedSave = (label: string): React.ReactNode => (
    <div className="run-save">
      <OversightLocked className="link">{label}</OversightLocked>
    </div>
  );
  const saveLinks = (labels: { readonly isNew: string }): React.ReactNode =>
    oversight && savable ? lockedSave(labels.isNew) : role !== 'writer' || !savable ? null : (
      <div className="run-save">
        {editing === undefined ? (
          <button type="button" className="link" disabled={refusedForMask} onClick={() => setSaving(true)}>
            {labels.isNew}
          </button>
        ) : (
          <>
            <button type="button" className="link" disabled={refusedForMask} onClick={change.start}>
              {RUN_COPY.saveChanges}
            </button>
            <button type="button" className="link" disabled={refusedForMask} onClick={() => setSaving(true)}>
              {RUN_COPY.saveAsNew}
            </button>
          </>
        )}
      </div>
    );

  // the preview already says why, when it was refused for the same thing as the run
  const failureNotice = run.failure === undefined || (previewRefused && runRefused !== undefined) ? null : (
    <div ref={noticeBox}>
      <RunFailure key={run.failure.code} failure={runFailureView(run.failure, sourceName, maskLocked)} canRetry={run.ask !== undefined && runFailureView(run.failure, sourceName, maskLocked).action !== undefined} onRetry={() => run.ask !== undefined && press(run.ask)} />
      {run.failure.code === 'CURSOR_INVALIDATED' && run.result !== undefined ? (
        <button type="button" className="secondary" onClick={() => press(run.result?.ask)}>
          {RUN_COPY.runAgain}
        </button>
      ) : null}
    </div>
  );

  let body: React.ReactNode;
  if (screen === 'heavy' ? kept.heavyHidden : screen === 'result' && kept.hidden) {
    body = kept.failed ? <HeldNotice why="unchecked" onRetry={kept.retry} /> : kept.unchecked ? <HeldUnavailable onRetry={kept.retry} /> : null;
  } else if (screen === 'outOfDate' && reasons !== undefined) {
    const own = saved?.item.ownedByYou === true;
    body = <OutOfDate reasons={reasons} offer={saved?.item.kind !== 'definition' ? undefined : own ? 'change' : 'copy'} onChange={() => saved?.onChangePattern()} onCopyAndChange={() => saved?.onCopyAndChange()} roleLine={viewerLine} editOff={editOff} />;
  } else if (screen === 'running') {
    body = <RunningScreen startLine={startingFromLine(startName, typeName, startedFrom === undefined ? undefined : showIds && !keyedStart ? startedFrom.ref.stableId : undefined)} startName={startName} definition={definition} nameOf={nameOf} onCancel={store.cancel} />;
  } else if (screen === 'heavy' && run.heavy !== undefined) {
    const heavy = run.heavy;
    body = (
      <HeavyScreen
        heavy={heavy}
        startName={startName}
        roleLine={viewerLine}
        editOff={editOff}
        onRefine={onEdit}
        refineLabel={builtIn === undefined ? undefined : RUN_COPY.copyToBuilder}
        onContinue={() => run.ask !== undefined && press({ definition: run.ask.definition, anchor: run.ask.anchor, continue: { limit: heavy.continueLimit } })}
        onCancel={back}
      />
    );
  } else if (screen === 'result' && shown !== undefined) {
    const page = run.pages[run.page];
    body = (
      <ResultScreen
        answer={shown}
        checked={kept.checked}
        at={page?.at ?? new Date()}
        page={run.page}
        before={run.pages.slice(0, run.page).reduce((sum, kept) => sum + kept.answer.matches.length, 0)}
        hasNext={run.page + 1 < run.pages.length || (runRefused === undefined && shown.nextCursor !== undefined)}
        reading={reading}
        mask={mask}
        personal={(type) => profile.entityTypes.find((candidate) => candidate.type === type)?.pii ?? []}
        keyProperties={(type) => profile.entityTypes.find((candidate) => candidate.type === type)?.keyProperties ?? []}
        keyed={(type) => profile.entityTypes.find((candidate) => candidate.type === type)?.keyed === true}
        startName={startName}
        typeName={typeName}
        add={add}
        evidenceOpener={evidenceOpener}
        notice={failureNotice}
        saveLink={role === 'viewer' && !oversight ? offPatternSave(RUN_COPY.save) : saveLinks({ isNew: RUN_COPY.save })}
        roleLine={viewerLine}
        editOff={editOff}
        onEdit={onEdit}
        editLabel={builtIn === undefined ? undefined : RUN_COPY.copyToBuilder}
        onRunAnother={() => {
          if (startedFrom !== undefined) start.decline(startedFrom);
          setFrom(undefined);
          back();
        }}
        onPrevious={store.previous}
        onNext={store.next}
      />
    );
  } else {
    body = (
      <PreviewScreen
        client={client}
        sourceId={sourceId}
        sourceName={sourceName}
        mask={mask}
        maskLocked={maskLocked}
        refusedFor={runRefused}
        valueHidden={valueHidden}
        preview={preview.state}
        retryPreview={preview.retry}
        typeName={typeName}
        entityType={definition.anchorType}
        candidates={start.candidates}
        chosen={start.anchor}
        onChoose={start.choose}
        showIds={showIds && !keyedStart}
        notice={
          run.cancelled ? (
            <div className="patterns-state" role="status" ref={noticeBox}>
              <p>{RUN_COPY.cancelled}</p>
              {run.ask === undefined ? null : (
                <button type="button" className="secondary" onClick={() => press(run.ask)}>
                  {RUN_COPY.runAgain}
                </button>
              )}
            </div>
          ) : refused ? (
            failureNotice
          ) : null
        }
        saveLinks={role === 'viewer' && savable && !oversight ? offPatternSave(RUN_COPY.savePattern) : saveLinks({ isNew: RUN_COPY.savePattern })}
        roleLine={viewerLine}
        editOff={editOff}
        onEdit={onEdit}
        editLabel={builtIn === undefined ? undefined : RUN_COPY.copyToBuilder}
        onRun={() => press()}
      />
    );
  }
  return (
    <div className="run-flow">
      {saved === undefined && builtIn === undefined ? null : (
        <div className="patterns-actions">
          <button type="button" className="secondary" onClick={saved?.onBack ?? builtIn?.onBack}>
            {PATTERNS_COPY.backToList}
          </button>
        </div>
      )}
      {builtIn === undefined ? null : <p className="search-panel-note">{RUN_COPY.builtInNote}</p>}
      {kept.cleared === undefined ? null : <ClearedLine text={clearedLine(kept.cleared)} />}
      {body}
      {saving && !refusedForMask ? (
        <SavePatternDialog
          client={client}
          sourceId={sourceId}
          subject={{ kind: 'definition', definition }}
          anchor={anchorRef}
          nameOf={nameOf}
          onClose={() => setSaving(false)}
          onRefused={() => onStale?.()}
          onDone={(notice, savedPattern) => {
            setSaving(false);
            setSavedName(savedPattern.name);
            onSaved(notice, { kind: 'new' }, savedPattern);
          }}
        />
      ) : null}
      {change.dialog === undefined || editing === undefined || refusedForMask ? null : <ChangeDialog name={editing.name} shared={editing.visibility === 'shared'} busy={change.busy} message={role === 'viewer' ? SAVED_COPY.viewerOnly : change.dialog.message} stale={change.dialog.stale} locked={change.dialog.locked === true || role !== 'writer'} onCancel={change.cancel} onCopy={change.copy} onEveryone={change.everyone} />}
    </div>
  );
}
