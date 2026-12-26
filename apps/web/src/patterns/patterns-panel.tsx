import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import { patternDefinitionSchema, type BuiltInDefinition, type GraphNode, type ListedPattern, type PatternDefinition, type SavedPattern, type TemplateListResponse, type TemplateRunOk } from '@neburyx/contracts';
import { withoutReadsWhileSourceChanged } from '../api/changed-source-guard.js';
import { useApiClient } from '../api/client-context.js';
import { heavyDecisionOfRun } from '../api/heavy-estimate.js';
import { useRequest } from '../api/use-request.js';
import { useProfile, useProfileReload, useProfileState } from '../canvas/profile-context.js';
import { useContextEpoch } from '../search/use-context-epoch.js';
import { OversightLocked, useOversightShown } from '../workspace/oversight-lock.js';
import { answeredData, usePatternRoleWhenProvided, useReloadMeWhenProvided, useShellData } from '../shell/shell-data.js';
import { Link } from 'react-router';
import { PATTERNS_PATH } from '../shell/navigation.js';
import { useClientState, useLoadedGraph, useSessionMask, useVisibleGraph } from '../state/context.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { partitionEdges } from '../state/loaded-graph.js';
import { useEvidenceHandle } from './evidence-handle.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { addResultToGraph, type AddedOutcome } from './add-to-graph.js';
import { useExpandStoreWhenProvided } from '../workspace/expand-context.js';
import { useStoreSelector } from '../state/store.js';
import { canRetry, offersRetry } from '../failure-notice.js';
import type { ApiFailure } from '../api/client.js';
import { continueWith, rateLimitedRetry } from '../banner/copy.js';
import { heavyHeadline, heavyLine } from '../banner/heavy-banner.js';
import { Dialog } from '../views/dialog.js';
import { RUN_COPY } from './run/run-copy.js';
import { EDITOR_SUBTITLE, failureView, type FailureView, maxHopsOf, maxPageOf, PATTERNS_COPY, SHELL_COPY, startHint, timeoutLabel } from './copy.js';
import { buildParams, fieldsOf, labelOf, observedAtOf, type FormValues } from './form-model.js';
import { PatternForm } from './pattern-form.js';
import { RunFailure } from './run-failure.js';
import { PatternResult } from './pattern-result.js';
import { useHeadHeight } from './use-head-height.js';
import { focusPatternsTool } from './patterns-tool.js';
import { StartEntityField } from './start-entity.js';
import type { RunAsk } from './pattern-run-store.js';
import { usePatternRun } from './use-pattern-run.js';
import { useRowActions, RowDialogs, type Notice } from './saved/use-row-actions.js';
import { useSavedPatterns } from './saved/use-saved-patterns.js';
import { PatternsHome } from './saved/patterns-home.js';
import { ownIsEmpty } from './saved/saved-list.js';
import { fromDefinition, withheldBy } from './builder/from-definition.js';
import { SavePatternDialog, type SaveMode } from './saved/save-dialog.js';
import { fieldsSummary, windowName } from './saved/preset-summary.js';
import { INITIAL, reduce, type Action, type BuilderState } from './builder/model.js';
import { PatternEditor, type EditingView, type ProfileView } from './builder/pattern-editor.js';
import { RunFlow, type RunHeader } from './run/run-flow.js';
import { SAVED_COPY, UNAVAILABLE_TEXT, isRoleRefusal, refusalText } from './saved/saved-copy.js';
import { OversightSaveOff, ViewerSaveOff } from './saved/viewer-save-off.js';
import { SavedPresetRun } from './saved/saved-run-area.js';
import { createSavedRunStore } from './saved/saved-run-store.js';
import { isReadable, kindLineOf, type ReadablePattern } from './saved/saved-model.js';
import { boundedRead } from '../api/read-wait.js';
import { askedOnce, heldAccessOf } from '../access/held-access.js';
import { namedRefs } from '../access/check-refs.js';
import { useHeldItem } from '../access/use-held-item.js';
import { OnScreenProvider } from '../access/on-screen.js';
import { ClearedLine, HeldUnavailable, clearedLine, HeldNotice } from '../access/held-notice.js';

type Reason = Extract<ListedPattern['availability'], { status: 'unavailable' }>['reasons'][number];

const stepOfReason = (reason: Reason): number | undefined => (reason.path?.[0] === 'steps' && typeof reason.path[1] === 'number' ? reason.path[1] : undefined);

/** What the editor says of a saved pattern it was opened from, in the words of the saved list. */
function editingViewOf(item: ReadablePattern, whole: boolean): EditingView {
  const reasons = item.availability.status === 'unavailable' ? item.availability.reasons : [];
  const stepNotes = new Map<number, string[]>();
  for (const reason of reasons) {
    const index = stepOfReason(reason);
    if (index !== undefined) stepNotes.set(index, [...(stepNotes.get(index) ?? []), UNAVAILABLE_TEXT[reason.code]]);
  }
  return {
    title: `${SAVED_COPY.changeTitle}: ${item.name}`,
    notes: whole ? [SAVED_COPY.changeLine] : [SAVED_COPY.changeLine, SAVED_COPY.changeUnplaced],
    loose: reasons.filter((reason) => stepOfReason(reason) === undefined).map((reason) => UNAVAILABLE_TEXT[reason.code]),
    stepNotes,
  };
}

type Preset = TemplateListResponse['presets'][number];

export function PatternsPanel() {
  const state = useClientState();
  const epoch = useContextEpoch(state);
  const mask = useSessionMask();
  const hasDraft = useRef(false);
  const previous = useRef({ mask, epoch });
  const [restarted, setRestarted] = useState(false);
  useEffect(() => {
    // the body is remounted by the same change that tells the wrapper the masking changed, so what the body held is read here, before it is forgotten
    const maskChanged = previous.current.mask !== mask;
    if (maskChanged && hasDraft.current) setRestarted(true);
    if (!maskChanged && previous.current.epoch !== epoch) setRestarted(false);
    if (previous.current.epoch !== epoch) hasDraft.current = false;
    previous.current = { mask, epoch };
  }, [mask, epoch]);
  return <PatternsBody key={epoch} hasDraft={hasDraft} restarted={restarted} onRestartedSeen={() => setRestarted(false)} />;
}

interface BodyProps {
  /** Whether the builder holds a draft, kept outside the body so that a restart of the panel can tell what was lost. */
  readonly hasDraft: React.RefObject<boolean>;
  readonly restarted: boolean;
  readonly onRestartedSeen: () => void;
}

function PatternsBody({ hasDraft, restarted, onRestartedSeen }: BodyProps) {
  const state = useClientState();
  const open = useApiClient();
  const client = useMemo(() => withoutReadsWhileSourceChanged(open, state), [open, state]);
  const mask = useSessionMask();
  const sourceId = useStoreSelector(state.investigation, (investigation) => investigation.sourceId);
  const maskLocked = useStoreSelector(state.maskLocked, (held) => held);
  const shell = useShellData();
  const sourceName = (sourceId === null ? undefined : answeredData(shell.sources)?.items.find((item) => item.id === sourceId)?.alias) ?? sourceId ?? '';
  const root = useRef<HTMLDivElement>(null);
  // called before the effects below that move the focus: they need the heading measured
  const head = useHeadHeight(root);
  const close = (): void => {
    state.presentation.setPatternsOpen(false);
    focusPatternsTool();
  };
  const cancelOrClose = useRef<() => void>(close);
  // the builder is a second view of the panel; the list stays mounted, hidden, so its form is as it was on the way back
  const [view, setView] = useState<'list' | 'builder' | 'run' | 'saved-preset'>('list');
  // the saved pattern whose run the run view shows, and the store of the saved run of a built-in pattern
  const [savedItem, setSavedItem] = useState<ReadablePattern | undefined>(undefined);
  // the draft the editor handed to the preview, and what the screen of the run says under the heading
  const [previewing, setPreviewing] = useState<PatternDefinition | undefined>(undefined);
  // the built-in definition whose run the run view shows, and the one a copy in the builder was made from
  const [builtIn, setBuiltIn] = useState<BuiltInDefinition | undefined>(undefined);
  const [copiedFrom, setCopiedFrom] = useState<BuiltInDefinition | undefined>(undefined);
  const [runHeader, setRunHeader] = useState<RunHeader | undefined>(undefined);
  const [presetId, setPresetId] = useState<string | undefined>(undefined);
  // the run of a built-in pattern is kept while the panel is open, so that choosing its card again after closing the form shows the result under its own pattern
  const presetRun = usePatternRun(client, sourceId ?? '', mask);
  const loadTemplates = useCallback((own: AbortSignal) => sourceId === null ? Promise.resolve({ ok: true as const, value: { sourceId: '', templates: [], presets: [] } }) : boundedRead((signal) => client.listTemplates(sourceId, signal), own), [client, sourceId]);
  const templates = useRequest(loadTemplates);
  const templateData = templates.state.phase === 'ready' || templates.state.phase === 'loading' ? templates.state.data : undefined;
  useEffect(() => {
    // the pattern Home handed over opens its form once the list holds it; one the list does not hold is dropped
    const handed = state.presentation.view.getState().patternsPreset;
    if (handed === undefined || templateData === undefined) return;
    state.presentation.setPatternsPreset(undefined);
    if (templateData.presets.some((candidate) => candidate.id === handed)) {
      setPresetId(handed);
      setView('list');
    }
  }, [state, templateData]);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const saved = useSavedPatterns(client, sourceId);
  const rows = useRowActions(client, saved.reload, setNotice);
  const oversight = useOversightShown();
  const role = usePatternRoleWhenProvided();
  const reloadMe = useReloadMeWhenProvided();
  const clientState = useClientState();
  const presetStore = useMemo(() => createSavedRunStore(client, sourceId, mask, () => askedOnce(clientState, sourceId)), [client, sourceId, mask, clientState]);
  useEffect(() => () => presetStore.dispose(), [presetStore]);
  const presetView = useStoreSelector(presetStore, (current) => current);
  const timeoutMs = sourceId === null ? undefined : answeredData(shell.sources)?.items.find((item) => item.id === sourceId)?.timeoutMs;
  const [builder, setBuilder] = useState<BuilderState>(INITIAL);
  const [editing, setEditing] = useState<{ readonly item: ReadablePattern; readonly whole: boolean; readonly baseline: string } | undefined>(undefined);
  const drafted = builder.draft.anchorType !== undefined;
  const mounted = useRef(false);
  useEffect(() => {
    // not on mount: a restarted panel starts empty, and the wrapper reads what the one before it held
    if (mounted.current) hasDraft.current = drafted;
    mounted.current = true;
  }, [drafted, hasDraft]);
  const profile = useProfile();
  const profileState = useProfileState();
  const profileView: ProfileView = profile !== undefined ? { kind: 'ready', profile } : profileState.sourceId === sourceId && profileState.request.phase === 'failed' ? { kind: 'failed', failure: profileState.request.failure } : { kind: 'loading' };
  const reloadProfile = useProfileReload();
  const maxHops = (sourceId === null ? undefined : answeredData(shell.sources)?.items.find((item) => item.id === sourceId)?.maxHops);
  const dispatch = (action: Action): void => {
    if (profile !== undefined) setBuilder((held) => reduce(profile, held, action));
  };
  const newButton = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLSelectElement>(null);
  const opened = useRef(false);
  // Cancel in the editor throws the draft away (the editor has asked first when there was one)
  const cancel = (): void => {
    setBuilder(INITIAL);
    setEditing(undefined);
    setToRead(undefined);
    setCopiedFrom(undefined);
    setPreviewing(undefined);
    setView('list');
  };
  const changed = editing !== undefined && JSON.stringify(builder.draft) !== editing.baseline;
  // the X and Escape of the builder and of the preview of a draft or of a change that was edited: closing throws the draft away, so it asks first
  const [askingClose, setAskingClose] = useState(false);
  const [savedDraft, setSavedDraft] = useState<string | undefined>(undefined);
  const emptyDraft = builder.draft.anchorType === undefined && builder.draft.steps.length === 0;
  const lostOnClose = editing !== undefined ? changed : !emptyDraft && JSON.stringify(builder.draft) !== savedDraft;
  const closeGuarded = (): void => (lostOnClose ? setAskingClose(true) : close());
  // the frame's Escape listener is set once, so it reads the current rule through a ref
  const closeRef = useRef(closeGuarded);
  closeRef.current = closeGuarded;
  const backToList = (): void => {
    setSavedItem(undefined);
    setBuiltIn(undefined);
    setPreviewing(undefined);
    setView('list');
  };
  // what is open of a pattern the list now gives as withheld holds types the person may no longer be told: it is dropped, and the list has the row that can only be deleted
  useEffect(() => {
    const open = savedItem?.id ?? editing?.item.id;
    if (open === undefined || saved.state.phase !== 'ready' || !saved.state.items.some((item) => item.id === open && !isReadable(item))) return;
    setEditing(undefined);
    setBuilder(INITIAL);
    backToList();
    setNotice({ text: SAVED_COPY.unavailable, tone: 'problem' });
  }, [saved.state, savedItem, editing]);
  const editingView = useMemo(
    () => (editing !== undefined ? editingViewOf(editing.item, editing.whole) : copiedFrom === undefined ? undefined : ({ title: SHELL_COPY.newPattern, notes: [`Copy of ${copiedFrom.name} · not saved`], loose: [], stepNotes: new Map() } satisfies EditingView)),
    [editing, copiedFrom],
  );
  /** A stored pattern as a draft. Only under a policy's mask was a person not given its values, which are then typed again. */
  const stored = (item: ReadablePattern): ReturnType<typeof fromDefinition> => fromDefinition(item.kind === 'definition' ? item.definition : undefined, state.maskRuleOf(sourceId) === undefined ? undefined : withheldBy(profile));
  // under a policy's mask it is the profile that tells what was withheld, so a pattern opened before it arrives is read again when it does; the builder shows nothing of the draft until then
  const [toRead, setToRead] = useState<{ readonly item: ReadablePattern; readonly asOwn: boolean } | undefined>(undefined);
  const openStored = (item: ReadablePattern, asOwn: boolean): void => {
    const opened = stored(item);
    setBuilder({ draft: opened.draft });
    setEditing(asOwn ? { item, whole: opened.whole, baseline: JSON.stringify(opened.draft) } : undefined);
    setToRead(profile === undefined && state.maskRuleOf(sourceId) !== undefined ? { item, asOwn } : undefined);
  };
  useEffect(() => {
    if (profile !== undefined && toRead !== undefined) openStored(toRead.item, toRead.asOwn);
  }, [profile, toRead]);
  useEffect(() => {
    // the builder stays open only while the person is known to be able to save what it builds
    if (role !== 'writer' && view === 'builder') setView('list');
  }, [role, view]);
  const change = (item: ListedPattern): void => {
    if (role !== 'writer') return;
    // a withheld pattern holds nothing to open: its row offers only Delete
    if (!isReadable(item)) return;
    setCopiedFrom(undefined);
    openStored(item, true);
    setSavedItem(undefined);
    setNotice(undefined);
    setView('builder');
  };
  // Edit on the run of a saved pattern: the person's own pattern opens for a change; another person's opens as a draft of the person's own
  const editSaved = (item: ReadablePattern): void => {
    if (role !== 'writer') return;
    if (item.ownedByYou) return change(item);
    setCopiedFrom(undefined);
    openStored(item, false);
    setSavedItem(undefined);
    setNotice(undefined);
    setView('builder');
  };
  const runBuiltIn = (item: BuiltInDefinition): void => {
    const parsed = patternDefinitionSchema.safeParse(item.definition);
    if (!parsed.success) {
      setNotice({ text: SAVED_COPY.unavailable, tone: 'problem' });
      return;
    }
    setNotice(undefined);
    setSavedItem(undefined);
    setCopiedFrom(undefined);
    setBuiltIn(item);
    setPreviewing(parsed.data);
    setRunHeader(undefined);
    setView('run');
  };
  // a copy of a built-in definition opens in the builder as a draft of the person's own, which Save pattern… keeps; the built-in does not change
  const copyBuiltIn = (item: BuiltInDefinition): void => {
    if (role !== 'writer') return;
    const opened = fromDefinition(item.definition);
    setToRead(undefined);
    setBuilder({ draft: opened.draft });
    setEditing(undefined);
    setSavedItem(undefined);
    setBuiltIn(undefined);
    setCopiedFrom(item);
    setNotice(undefined);
    setView('builder');
  };
  const principalName = answeredData(shell.me)?.principal.displayName ?? '';
  const copyAndChange = async (item: ListedPattern): Promise<void> => {
    const copied = await client.copyPattern(item.id);
    if (!copied.ok) {
      if (copied.failure.code !== 'ABORTED') setNotice({ text: refusalText(copied.failure), tone: 'problem' });
      if (isRoleRefusal(copied.failure)) {
        reloadMe();
        saved.reload();
      }
      return;
    }
    saved.reload();
    // by the time the copy answers the role may have gone, so the decision is the current one
    entrances.current.change({ ...copied.value, ownedByYou: true, owner: { name: principalName }, availability: { status: 'available' } } as ReadablePattern);
  };
  const presetOf = useRef<string | undefined>(undefined);
  const runSaved = (item: ListedPattern): void => {
    setNotice(undefined);
    if (!isReadable(item)) {
      setSavedItem(undefined);
      setNotice({ text: SAVED_COPY.unavailable, tone: 'problem' });
      return;
    }
    setSavedItem(item);
    if (item.kind === 'preset-run') {
      // the result of the same saved run stays under a next run that gives none; another pattern starts clean
      if (presetOf.current !== item.id) presetStore.clear();
      presetOf.current = item.id;
      setView('saved-preset');
      if (!item.askForStartingEntity && item.availability.status === 'available') presetStore.run({ id: item.id, kind: item.kind });
      return;
    }
    const parsed = patternDefinitionSchema.safeParse(item.definition);
    if (!parsed.success) {
      setSavedItem(undefined);
      setNotice({ text: SAVED_COPY.unavailable, tone: 'problem' });
      return;
    }
    setPreviewing(parsed.data);
    setRunHeader(undefined);
    setView('run');
  };
  const afterSave = (notice: Notice, mode: SaveMode, _saved?: SavedPattern): void => {
    setNotice(notice);
    // a draft saved from its preview is no longer lost by closing, until it is edited again
    if (mode.kind === 'new' && notice.tone === 'done') {
      setSavedDraft(JSON.stringify(builder.draft));
      setCopiedFrom(undefined);
    }
    saved.reload();
    if (mode.kind === 'change' && notice.tone === 'done') {
      setBuilder(INITIAL);
      setEditing(undefined);
      setPreviewing(undefined);
      setView('list');
    }
  };
  const entrances = useRef({ runSaved, change, runBuiltIn, copyBuiltIn });
  entrances.current = { runSaved, change, runBuiltIn, copyBuiltIn };
  const handedSaved = useStoreSelector(state.presentation.view, (current) => current.patternsSaved);
  useEffect(() => {
    // a failed read drops the hand-off without the "not there any more" sentence: the list already shows its own failure
    if (handedSaved === undefined) return;
    const list = saved.state;
    if (list.phase === 'loading') return;
    if (list.phase === 'failed' || (list.phase === 'ready' && list.moreFailure !== undefined)) {
      state.presentation.setPatternsSaved(undefined);
      return;
    }
    const found = list.items.find((candidate) => candidate.id === handedSaved.id);
    if (found !== undefined) {
      state.presentation.setPatternsSaved(undefined);
      if (handedSaved.action === 'change' && found.kind === 'definition') entrances.current.change(found);
      else entrances.current.runSaved(found);
      return;
    }
    if (list.nextCursor !== null) {
      if (!list.loadingMore) saved.loadMore();
      return;
    }
    state.presentation.setPatternsSaved(undefined);
    setNotice({ text: SAVED_COPY.handedGone, tone: 'problem' });
  }, [state, saved, handedSaved]);
  const handedBuiltIn = useStoreSelector(state.presentation.view, (current) => current.patternsBuiltIn);
  useEffect(() => {
    if (handedBuiltIn === undefined || templateData === undefined) return;
    state.presentation.setPatternsBuiltIn(undefined);
    const definition = templateData.builtInDefinitions?.find((candidate) => candidate.id === handedBuiltIn.id);
    if (definition === undefined) setNotice({ text: SAVED_COPY.handedGone, tone: 'problem' });
    else if (handedBuiltIn.action === 'copy') entrances.current.copyBuiltIn(definition);
    else entrances.current.runBuiltIn(definition);
  }, [state, templateData, handedBuiltIn]);
  useEffect(() => {
    if (view === 'list') cancelOrClose.current = presetRun.running && presetId !== undefined ? presetRun.cancel : close;
  }, [view, presetRun.running, presetRun.cancel, presetId]);
  useEffect(() => {
    if (view === 'saved-preset') cancelOrClose.current = presetView.running ? presetStore.cancel : close;
  }, [view, presetView.running, presetStore]);
  const before = useRef(view);
  useEffect(() => {
    const was = before.current;
    before.current = view;
    if (view === 'builder') {
      opened.current = true;
      // back from the preview the editor is as it was left, and the focus goes to its Preview button
      if (was === 'run') root.current?.querySelector<HTMLElement>('.pattern-editor-actions .primary')?.focus();
      else startRef.current?.focus();
    } else if (view !== 'run' && opened.current) newButton.current?.focus();
  }, [view]);
  useEffect(() => {
    const frame = root.current?.closest('.panel-frame');
    if (frame === null || frame === undefined) return undefined;
    const onKey = (event: Event): void => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      // in the builder Escape closes the panel; the list below, hidden, may hold a run that Escape would cancel
      if (viewRef.current === 'builder') closeRef.current();
      else cancelOrClose.current();
    };
    frame.addEventListener('keydown', onKey);
    return () => frame.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="patterns-panel pattern-screens" ref={root}>
      <div className="patterns-head" ref={head}>
        <div className="search-panel-header">
          <h2 className="search-panel-heading">{view === 'list' ? PATTERNS_COPY.title : view === 'run' ? (runHeader?.title ?? RUN_COPY.previewTitle) : view === 'saved-preset' ? (savedItem?.name ?? PATTERNS_COPY.title) : (editingView?.title ?? SHELL_COPY.newPattern)}</h2>
          <button type="button" className="legend-close" aria-label={view === 'builder' ? PATTERNS_COPY.closeBuilder : PATTERNS_COPY.close} onClick={view === 'builder' || (view === 'run' && savedItem === undefined) ? closeGuarded : close}>
            <span className="icon icon-clear" aria-hidden="true" />
          </button>
        </div>
        {sourceId === null || view === 'list' ? null : (
          <p className="search-panel-note patterns-subhead">{view === 'run' ? (runHeader?.subtitle ?? RUN_COPY.draft) : view === 'saved-preset' ? (savedItem === undefined ? '' : kindLineOf(savedItem, templateData?.presets)) : editing === undefined ? EDITOR_SUBTITLE : changed ? `${editing.item.name} · ${RUN_COPY.changesNotSaved}` : editing.item.name}</p>
        )}
      </div>
      {view === 'list' ? <p className="search-panel-note">{PATTERNS_COPY.intro}</p> : null}
      {view === 'list' && sourceId !== null ? (
        <Link className="link" to={`${PATTERNS_PATH}?source=${encodeURIComponent(sourceId)}`}>
          {PATTERNS_COPY.openLibrary}
        </Link>
      ) : null}
      {notice === undefined ? null : (
        <p className="search-panel-note" role={notice.tone === 'problem' ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}
      {restarted && view === 'list' ? (
        <p className="search-panel-note" role="status">
          {SHELL_COPY.restartedByMask}
        </p>
      ) : null}
      {sourceId === null ? (
        <p className="search-panel-note">{PATTERNS_COPY.noPatterns}</p>
      ) : (
        <>
          {view === 'list' && role === 'writer' && !ownIsEmpty(saved) ? (
            <div className="patterns-actions">
              <button type="button" className="secondary" ref={newButton} onClick={() => {
                  onRestartedSeen();
                  setNotice(undefined);
                  setSavedItem(undefined);
                  setCopiedFrom(undefined);
                  if (editing !== undefined) {
                    setBuilder(INITIAL);
                    setEditing(undefined);
                  }
                  setView('builder');
                }}>
                <span aria-hidden="true">+ </span>
                {SHELL_COPY.newPattern}
              </button>
            </div>
          ) : null}
          <OnScreenProvider value={view === 'list'}>
          <div hidden={view !== 'list'}>
            {templates.state.phase === 'loading' && templateData === undefined ? (
              <p className="search-panel-note" role="status">
                {PATTERNS_COPY.loading}
              </p>
            ) : null}
            {templates.state.phase === 'failed' ? <TemplatesFailure failure={templates.state.failure} sourceName={sourceName} retry={templates.reload} /> : null}
            <PatternsHome
              sourceName={sourceName}
              saved={saved}
              rows={rows}
              presets={templateData?.presets}
              definitions={templateData?.builtInDefinitions}
              words={sourceId === null ? undefined : { client, sourceId, mask, onRunDefinition: runBuiltIn, onCopyDefinition: copyBuiltIn }}
              onRun={runSaved}
              onChange={change}
              onCopyAndChange={(item) => void copyAndChange(item)}
              newRef={newButton}
              onNewPattern={() => {
                onRestartedSeen();
                setNotice(undefined);
                setCopiedFrom(undefined);
                setView('builder');
              }}
              onRunPreset={(preset) => {
                setNotice(undefined);
                if (presetRun.ask?.id !== preset.id) {
                  presetRun.cancel();
                  presetRun.clear();
                }
                setPresetId(presetId === preset.id ? undefined : preset.id);
              }}
              selectedPresetId={presetId}
              presetPanel={
                templateData !== undefined && presetId !== undefined && templateData.presets.some((candidate) => candidate.id === presetId) ? (
                  <PatternsWorkbench client={client} sourceId={sourceId} sourceName={sourceName} mask={mask} list={templateData} presetId={presetId} run={presetRun} onSaved={(notice) => { setNotice(notice); saved.reload(); }} onRefused={saved.reload} />
                ) : null
              }
            />
          </div>
          </OnScreenProvider>
          {view === 'saved-preset' && savedItem !== undefined && templateData !== undefined ? (
            <SavedPresetRun
              client={client}
              sourceId={sourceId}
              sourceName={sourceName}
              mask={mask}
              store={presetStore}
              target={saved.state.phase === 'ready' ? (saved.state.items.filter(isReadable).find((item) => item.id === savedItem.id) ?? savedItem) : savedItem}
              presets={templateData?.presets}
              profile={profile}
              timeoutMs={timeoutMs}
              onBack={backToList}
              onStale={saved.reload}
              onRan={saved.markRun}
            />
          ) : null}
          {view === 'builder' || (view === 'run' && savedItem === undefined) ? (
            <div hidden={view !== 'builder'}>
              <PatternEditor
                profile={profileView}
                retryProfile={reloadProfile}
                client={client}
                sourceId={sourceId}
                sourceName={sourceName}
                mask={mask}
                maskLocked={maskLocked}
                maxHops={maxHops}
                state={builder}
                dispatch={dispatch}
                onCancel={cancel}
                onPreview={(definition) => {
                  setPreviewing(definition);
                  setRunHeader(undefined);
                  setNotice(undefined);
                  setView('run');
                }}
                startRef={startRef}
                editing={editingView}
              />
            </div>
          ) : null}
          {view === 'run' && previewing !== undefined && profile === undefined ? (
            profileView.kind === 'failed' && profileView.failure !== undefined ? (
              <>
                <TemplatesFailure failure={profileView.failure} sourceName={sourceName} retry={reloadProfile} />
                <div className="patterns-actions">
                  <button type="button" className="secondary" onClick={backToList}>
                    {PATTERNS_COPY.backToList}
                  </button>
                </div>
              </>
            ) : (
              <p className="search-panel-note" role="status">
                {PATTERNS_COPY.loading}
              </p>
            )
          ) : null}
          {view === 'saved-preset' && savedItem !== undefined && templateData === undefined ? (
            templates.state.phase === 'failed' ? (
              <>
                <TemplatesFailure failure={templates.state.failure} sourceName={sourceName} retry={templates.reload} />
                <div className="patterns-actions">
                  <button type="button" className="secondary" onClick={backToList}>
                    {PATTERNS_COPY.backToList}
                  </button>
                </div>
              </>
            ) : (
              <p className="search-panel-note" role="status">
                {PATTERNS_COPY.loading}
              </p>
            )
          ) : null}
          {view === 'run' && previewing !== undefined && profile !== undefined ? (
            <RunFlow
              key={builtIn?.id ?? savedItem?.id ?? 'draft'}
              client={client}
              sourceId={sourceId}
              sourceName={sourceName}
              mask={mask}
              profile={profile}
              definition={previewing}
              editing={savedItem === undefined ? editing?.item : undefined}
              changed={changed}
              builtIn={builtIn === undefined ? undefined : { name: builtIn.name, onBack: backToList }}
              onEdit={builtIn !== undefined ? () => copyBuiltIn(builtIn) : savedItem === undefined ? () => setView('builder') : () => editSaved(savedItem)}
              onSaved={afterSave}
              onStale={saved.reload}
              {...(savedItem === undefined || savedItem.kind !== 'definition'
                ? {}
                : {
                    saved: {
                      item: saved.state.phase === 'ready' ? (saved.state.items.filter(isReadable).find((candidate) => candidate.id === savedItem.id) ?? savedItem) : savedItem,
                      onBack: backToList,
                      onStale: saved.reload,
                      onRan: saved.markRun,
                      onChangePattern: () => editSaved(savedItem),
                      onCopyAndChange: () => void copyAndChange(savedItem),
                    },
                  })}
              onHeader={setRunHeader}
              close={savedItem === undefined ? closeGuarded : close}
              escape={cancelOrClose}
            />
          ) : null}
        </>
      )}
      {askingClose ? (
        <Dialog title={editing === undefined ? RUN_COPY.closeDraftTitle : RUN_COPY.closeChangesTitle} onClose={() => setAskingClose(false)}>
          {() => (
            <div className="rename-form">
              <p>{editing === undefined ? RUN_COPY.closeDraftText : RUN_COPY.closeChangesText}</p>
              <div className="rename-actions">
                <button type="button" className="secondary" onClick={() => setAskingClose(false)}>
                  {RUN_COPY.keepEditing}
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    setAskingClose(false);
                    close();
                  }}
                >
                  {editing === undefined ? RUN_COPY.closeDraftConfirm : RUN_COPY.closeChangesConfirm}
                </button>
              </div>
            </div>
          )}
        </Dialog>
      ) : null}
      <RowDialogs actions={rows} />
    </div>
  );
}

/** A limit the source refuses is named by the form's own field: "Max hops can be at most 2 on this source.", not by the builder's word for it. */
function refusalInFormWords(view: FailureView, failure: ApiFailure, preset: Preset): FailureView {
  if (failure.code !== 'QUERY_BUDGET_EXCEEDED') return view;
  const hops = maxHopsOf(failure);
  const page = maxPageOf(failure);
  if (hops !== undefined) return { ...view, text: `${labelOf(preset, 'maxHops')} can be at most ${hops} on this source.` };
  if (page !== undefined) return { ...view, text: `${labelOf(preset, 'limit')} can be at most ${page} on this source.` };
  return view;
}

function TemplatesFailure({ failure, sourceName, retry }: { readonly failure: ApiFailure; readonly sourceName: string; readonly retry: () => void }) {
  const view = failureView(failure, sourceName);
  return (
    <div className="patterns-state" role="alert">
      <p>{view.text}</p>
      <p>{view.detail}</p>
      {offersRetry(failure) ? (
        <button type="button" className="secondary" onClick={retry}>
          {PATTERNS_COPY.retry}
        </button>
      ) : null}
    </div>
  );
}

interface WorkbenchProps {
  readonly client: ReturnType<typeof withoutReadsWhileSourceChanged>;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly mask: boolean;
  readonly list: TemplateListResponse;
  /** The built-in pattern whose form this is. */
  readonly presetId: string;
  readonly run: ReturnType<typeof usePatternRun>;
  readonly onSaved: (notice: Notice) => void;
  readonly onRefused: () => void;
}

function PatternsWorkbench({ client, sourceId, sourceName, mask, list, presetId, run, onSaved, onRefused }: WorkbenchProps) {
  const state = useClientState();
  const profile = useProfile();
  const graph = useLoadedGraph();
  const shell = useShellData();
  const selection = useStoreSelector(state.presentation.view, (view) => view.selection);
  // the preset Home handed over, read when the list is shown and cleared after the commit; a preset the list does not hold falls back to the first
  const selectedId = presetId;
  useEffect(() => state.presentation.setPatternsPreset(undefined), [state]);
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [chosen, setChosen] = useState<GraphNode | undefined>(undefined);
  const [added, setAdded] = useState<{ readonly result: TemplateRunOk; readonly outcome: AddedOutcome } | undefined>(undefined);
  const expansions = useExpandStoreWhenProvided();
  const role = usePatternRoleWhenProvided();
  const oversight = useOversightShown();
  const [saving, setSaving] = useState<Readonly<Record<string, unknown>> | undefined>(undefined);
  useEffect(() => setSaving(undefined), [sourceId, mask]);
  const startField = useRef<HTMLSelectElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const preset: Preset = list.presets.find((candidate) => candidate.id === selectedId) ?? list.presets[0] ?? ({} as Preset);
  const template = list.templates.find((candidate) => candidate.id === preset.template);
  const sources = answeredData(shell.sources)?.items ?? [];
  const source = sources.find((item) => item.id === sourceId);
  const typeName = (type: string | undefined): string => (type === undefined ? '' : (profile?.entityTypes.find((candidate) => candidate.type === type)?.displayName ?? type));

  const fields = useMemo(
    () =>
      template === undefined
        ? []
        : fieldsOf(preset, template.paramsSchema, {
            entityTypes: (profile?.entityTypes ?? []).map((type) => ({ value: type.type, text: type.displayName })),
            relationshipTypes: (profile?.relationshipTypes ?? []).map((type) => ({ value: type.type, text: type.type })),
            observedAt: observedAtOf(profile, preset),
          }),
    [preset, template, profile],
  );

  const anchorType = preset.bind.anchor;
  const candidates = useMemo(() => {
    const ofType = graph.nodes.filter((node) => node.ref.entityType === anchorType);
    const chosenKeys = selection;
    return [...ofType.filter((node) => chosenKeys.has(elementKey(node.ref))), ...ofType.filter((node) => !chosenKeys.has(elementKey(node.ref)))];
  }, [graph, anchorType, selection]);
  const selected = candidates.filter((node) => selection.has(elementKey(node.ref)));
  // the person's choice, else the one selected entity of the type, else the entity the investigation was opened on when it is of the type and loaded
  const startingEntity = useStoreSelector(state.investigation, (investigation) => investigation.record?.startingEntity);
  const opened = startingEntity === null || startingEntity === undefined ? undefined : candidates.find((node) => node.ref.entityType === startingEntity.entityType && node.ref.stableId === startingEntity.stableId);
  const anchor: GraphNode | undefined = chosen !== undefined && chosen.ref.entityType === anchorType ? chosen : selected.length === 1 ? selected[0] : opened;
  const hasEntity = anchor !== undefined;

  useEffect(() => {
    startField.current?.focus();
  }, []);

  const change = (key: string, value: string): void => {
    setValues((previous) => ({ ...previous, [key]: value }));
    setErrors((previous) => {
      const owner = key.split('.')[0] ?? key;
      const { [owner]: _gone, ...rest } = previous;
      return rest;
    });
    run.clear();
  };

  const submit = (ask?: RunAsk): void => {
    if (ask !== undefined) return run.run(ask);
    if (anchor === undefined) return;
    const built = buildParams(fields, values, { entityType: anchor.ref.entityType, stableId: anchor.ref.stableId });
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    run.run({ id: preset.id, params: built.params });
  };

  const save = (): void => {
    const built = buildParams(fields, values, { entityType: anchorType ?? '', stableId: '' });
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    const { ref: _start, ...params } = built.params;
    setSaving(params);
  };

  useEffect(() => {
    const failure = run.failure;
    if (failure === undefined || failure.code !== 'QUERY_BUDGET_EXCEEDED') return;
    const page = maxPageOf(failure);
    const hops = maxHopsOf(failure);
    setValues((previous) => ({ ...previous, ...(page === undefined ? {} : { limit: String(page) }), ...(hops === undefined ? {} : { maxHops: String(hops) }) }));
  }, [run.failure]);


  const kept = useHeldItem(state, run.result !== undefined || run.heavy !== undefined || run.running ? run.made : undefined, run.drop, { result: run.result, resultMade: run.resultMade, storedAbove: true, heavy: run.heavy, other: run.result !== undefined && run.result.presetId !== preset.id, mask, refs: () => namedRefs(run.result) });
  const heavy = run.heavy === undefined || kept.heavyHidden ? undefined : heavyDecisionOfRun(run.heavy);
  const timeout = source?.timeoutMs;
  const failure = run.failure === undefined ? undefined : refusalInFormWords(failureView(run.failure, sourceName), run.failure, preset);
  // a result is shown only under the pattern that produced it
  const result = !kept.hidden && run.result !== undefined && run.result.presetId === preset.id ? run.result : undefined;
  const firstMatch = result?.matchIds[0];
  const principalId = answeredData(shell.me)?.principal.id;
  const sourceChanged = useStoreSelector(state.investigation, (investigation) => isSourceChanged(investigation.record?.sourceState));
  // the control follows what the investigation holds: a result whose entities and relationships are all loaded is on the canvas already
  const allLoaded = useStoreSelector(state.investigation, (investigation) => {
    if (result === undefined) return false;
    const nodes = new Set(investigation.nodeRefs.map(elementKey));
    const edges = new Set(investigation.edgeRefs.map(edgeKey));
    return result.nodes.every((node) => nodes.has(elementKey(node.ref))) && result.edges.every((edge) => edges.has(edgeKey(edge.ref)));
  });
  const evidence = useEvidenceHandle();
  const visible = useVisibleGraph();
  const evidenceOpener = evidence === undefined || result === undefined
    ? undefined
    : (reference: string): (() => void) | undefined => {
        const drawn = new Set(partitionEdges(visible).drawable.map((edge) => edgeKey(edge.ref)));
        const edge = result.edges.find((candidate) => candidate.evidenceRefs.includes(reference) && drawn.has(edgeKey(candidate.ref)));
        return edge === undefined ? undefined : () => void evidence.open(edge.ref);
      };
  const addControl =
    result === undefined || sourceChanged || principalId === undefined
      ? undefined
      : { state: (run.running ? 'running' : allLoaded ? 'onCanvas' : 'ready') as 'running' | 'onCanvas' | 'ready', disabled: run.running || allLoaded, onAdd: () => {
          setAdded({ result, outcome: addResultToGraph(state, result, { sourceId, principalId, mask, expansions }) });
        } };

  return (
    <>
      <StartEntityField
        client={client}
        sourceId={sourceId}
        mask={mask}
        label={labelOf(preset, 'anchor')}
        entityType={anchorType ?? ''}
        candidates={candidates}
        chosenKey={anchor === undefined ? undefined : elementKey(anchor.ref)}
        onChoose={(node) => {
          setChosen(node);
          run.clear();
        }}
        selectRef={startField}
        collapsedSearch
      />
      <PatternForm fields={fields} values={values} errors={errors} onChange={change} />
      <div className="patterns-actions">
        {run.running ? (
          <button type="button" className="secondary" onClick={run.cancel}>
            {PATTERNS_COPY.cancel}
          </button>
        ) : (
          <button type="button" className="primary" disabled={!hasEntity} onClick={() => submit()}>
            {PATTERNS_COPY.run}
          </button>
        )}
        {timeout === undefined ? null : <span className="search-panel-note">{timeoutLabel(timeout)}</span>}
        {oversight ? <OversightLocked className="link">{PATTERNS_COPY.savePattern}</OversightLocked> : role !== 'writer' ? null : (
          <button type="button" className="link" ref={saveButton} onClick={save}>
            {PATTERNS_COPY.savePattern}
          </button>
        )}
      </div>
      {hasEntity ? null : <p className="search-panel-note">{startHint(labelOf(preset, 'anchor'))}</p>}
      {saving === undefined || template === undefined ? null : (
        <SavePatternDialog
          client={client}
          sourceId={sourceId}
          subject={{ kind: 'preset', presetId: preset.id, presetName: preset.name, templateVersion: template.version, params: saving, summary: fieldsSummary(fields, saving), suggestedName: [preset.name, windowName(saving)].filter((part) => part !== undefined).join(', '), startLabel: labelOf(preset, 'anchor').toLowerCase() }}
          anchor={anchor === undefined ? undefined : { entityType: anchor.ref.entityType, stableId: anchor.ref.stableId }}
          nameOf={typeName}
          onRefused={onRefused}
          onClose={() => {
            setSaving(undefined);
            saveButton.current?.focus();
          }}
          onDone={(notice) => {
            setSaving(undefined);
            onSaved(notice);
            saveButton.current?.focus();
          }}
        />
      )}
      {run.running ? (
        <p className="patterns-state" role="status">
          {`Running${timeout === undefined ? '' : ` · ${timeoutLabel(timeout)}`}`}
        </p>
      ) : null}
      {run.cancelled ? (
        <div className="patterns-state" role="status">
          <p>{PATTERNS_COPY.cancelled}</p>
          {run.ask === undefined ? null : (
            <button type="button" className="secondary" onClick={() => submit(run.ask)}>
              {PATTERNS_COPY.runAgain}
            </button>
          )}
        </div>
      ) : null}
      {failure === undefined || run.failure === undefined ? null : <RunFailure key={run.failure.code} failure={failure} fieldSet={run.failure.code === 'QUERY_BUDGET_EXCEEDED' && (maxPageOf(run.failure) ?? maxHopsOf(run.failure)) !== undefined} canRetry={run.ask !== undefined && canRetry(run.failure)} onRetry={() => submit(run.ask)} />}
      {heavy === undefined || heavy.kind !== 'heavy' || run.ask === undefined ? null : (
        <div className="patterns-state" data-tone="warning" role="alert">
          <p>{heavyHeadline(heavy.estimate, heavy.threshold)}</p>
          <p>{heavyLine(heavy.pageSize)}</p>
          <div className="patterns-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                run.clear();
                startField.current?.focus();
              }}
            >
              {PATTERNS_COPY.refine}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                const ask = run.ask;
                if (ask === undefined) return;
                const asked = typeof ask.params['limit'] === 'number' ? ask.params['limit'] : heavy.pageSize;
                submit({ id: ask.id, params: { ...ask.params, limit: Math.min(asked, heavy.pageSize) }, continue: true });
              }}
            >
              {continueWith(heavy.pageSize)}
            </button>
          </div>
        </div>
      )}
      {result !== undefined && (run.failure !== undefined || run.cancelled || run.heavy !== undefined) ? (
        <p className="search-panel-note" role="status">
          {PATTERNS_COPY.earlierResult}
        </p>
      ) : null}
      {kept.cleared === undefined ? null : <ClearedLine text={clearedLine(kept.cleared)} />}
      {kept.failed ? <HeldNotice why="unchecked" onRetry={kept.retry} /> : kept.unchecked ? <HeldUnavailable onRetry={kept.retry} /> : null}
      {result === undefined ? null : (
        <PatternResult
          result={result}
          elapsedMs={run.elapsedMs}
          checked={kept.checked}
          {...(addControl === undefined ? {} : { add: addControl })}
          {...(added === undefined || added.result !== result ? {} : { added: added.outcome })}
          {...(evidenceOpener === undefined ? {} : { evidenceOpener })}
          matchHeading={firstMatch === undefined ? PATTERNS_COPY.matchHeading : typeName(firstMatch.entityType)}
          sharedHeading={result.links !== undefined ? PATTERNS_COPY.reachedHeading : `Shared ${typeName(preset.bind.attribute).toLowerCase() || 'attribute'}`}
        />
      )}
      {result === undefined ? null : oversight ? <OversightSaveOff /> : role === 'viewer' ? <ViewerSaveOff /> : null}
    </>
  );
}
