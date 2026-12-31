import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useLocation } from 'react-router';
import type { AdminLimit, AdminLimitKey, AdminLimitsResponse, AdminLimitVersion, SourceSummary } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { isServerFailure, type ApiFailure } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, overviewSources, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { COPY } from '../sources/copy.js';
import { useExpandStoreWhenProvided } from '../workspace/expand-context.js';
import { IN_SECONDS, movedOnto, readDraft, textOf, type LimitDraft } from './budget-draft.js';
import { ChangeRow } from './change-list.js';
import { LIMIT_NAMES } from './limit-names.js';
import './admin-budgets.css';

const count = (value: number) => value.toLocaleString('en-US');
const seconds = (value: number) => `${value / 1000} s`;

const LIMITS: Record<AdminLimitKey, { readonly label: string; readonly short: string; readonly format: (value: number) => string; readonly note?: string }> = {
  maxPage: { label: LIMIT_NAMES.maxPage, short: 'Neighbors per page', format: count },
  maxHops: { label: LIMIT_NAMES.maxHops, short: 'Max hops', format: count },
  timeoutMs: { label: LIMIT_NAMES.timeoutMs, short: 'Timeout', format: seconds },
  pathResultsCap: { label: LIMIT_NAMES.pathResultsCap, short: 'Path results cap', format: count },
  userConcurrency: { label: LIMIT_NAMES.userConcurrency, short: 'Concurrent reads per user', format: count, note: 'per source, per user' },
  sourceConcurrency: { label: LIMIT_NAMES.sourceConcurrency, short: 'Concurrent reads per source', format: count, note: 'all users together' },
  queueWaitMs: { label: LIMIT_NAMES.queueWaitMs, short: 'Slot wait', format: seconds, note: 'then "source busy, retry"' },
  heavyOpThreshold: { label: LIMIT_NAMES.heavyOpThreshold, short: 'Warning threshold', format: count, note: 'matches before a read asks to be confirmed' },
};

const ORIGINS: Record<AdminLimit['origin'], string> = {
  default: 'Product default',
  mapping: 'Configuration file',
  saved: 'Saved limits',
  ceiling: 'Product ceiling',
};

/** The threshold has a ceiling of the configuration file and none of the product's. */
function boundsOf({ key, productCeiling, mappingCeiling }: AdminLimit): (string | undefined)[] {
  const { format } = LIMITS[key];
  if (key === 'heavyOpThreshold') {
    if (mappingCeiling !== null) return [`Ceiling ${format(mappingCeiling)}, set in the configuration file`];
    return [productCeiling === null ? undefined : `Ceiling ${format(productCeiling)}, the default; the configuration file can raise it`];
  }
  return [productCeiling === null ? undefined : `Product ceiling ${format(productCeiling)}`, mappingCeiling === null ? undefined : `Source ceiling ${format(mappingCeiling)}`];
}

interface LimitRowProps {
  readonly limit: AdminLimit;
  readonly text: string | undefined;
  readonly error: string | undefined;
  readonly edited: boolean;
  readonly busy: boolean;
  readonly type: (text: string) => void;
}

function LimitRow({ limit, text, error, edited, busy, type }: LimitRowProps) {
  const { key } = limit;
  const { label, format, note } = LIMITS[key];
  const id = `budget-${key}`;
  const bounds = [...boundsOf(limit), note].filter((part) => part !== undefined);
  const unit = IN_SECONDS.has(key) ? 's' : undefined;
  return (
    <div className="budget-limit">
      <div className="budget-limit-name">
        <label htmlFor={id}>{label}</label>
        <span id={`${id}-bounds`}>{bounds.join(' · ')}</span>
        {edited ? <span className="budget-unsaved">Your unsaved value · was {format(limit.value)}</span> : null}
        {error === undefined ? null : (
          <span className="budget-error" id={`${id}-error`}>
            {error}
          </span>
        )}
      </div>
      <div className="budget-field">
        <span id={`${id}-origin`}>{ORIGINS[limit.origin]}</span>
        <div className="budget-input" data-unsaved={edited ? true : undefined}>
          <input
            id={id}
            inputMode={unit === undefined ? 'numeric' : 'decimal'}
            autoComplete="off"
            value={text ?? textOf(key, limit.value)}
            readOnly={busy}
            aria-invalid={error !== undefined}
            aria-describedby={`${id}-bounds ${id}-origin${unit === undefined ? '' : ` ${id}-unit`}${error === undefined ? '' : ` ${id}-error`}`}
            onChange={(event) => type(event.target.value)}
          />
          {unit === undefined ? null : (
            // the unit follows the typed value: what stands before it is as wide as the value, and shows nothing
            <span className="budget-unit" data-value={text ?? textOf(key, limit.value)}>
              <abbr id={`${id}-unit`} title="seconds">
                {unit}
              </abbr>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** What becomes of the draft of one source: a value, or what an answer that comes late makes of the draft there is by then. */
type Keep = (next: LimitDraft | undefined | ((now: LimitDraft | undefined) => LimitDraft | undefined)) => void;

interface FormProps {
  readonly sourceId: string;
  readonly answer: AdminLimitsResponse;
  readonly draft: LimitDraft | undefined;
  readonly keep: Keep;
  readonly reading: boolean;
  /** Another version was stored since the draft was begun, so nothing of it can be saved. */
  readonly stale: boolean;
  /** Told that a save met another version; the values typed stay. */
  readonly conflicted: () => void;
  readonly discard: () => void;
  readonly refused: (failure: ApiFailure) => void;
  /** Told the version a save stored, so that what was read under the old limits is read again. */
  readonly saved: (version: number) => void;
}

function LimitForm({ sourceId, answer, draft, keep, reading, stale, conflicted, discard, refused, saved }: FormProps) {
  const client = useApiClient();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ApiFailure>();
  const [done, setDone] = useState(false);
  const busy = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const texts = draft?.texts ?? {};
  const { changed, errors, edited } = readDraft(answer.limits, texts);
  const valid = Object.keys(errors).length === 0;
  const submit = async () => {
    if (busy.current || reading || stale) return;
    if (!valid) {
      form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    if (draft === undefined || Object.keys(changed).length === 0) return;
    busy.current = true;
    setSaving(true);
    setFailure(undefined);
    setDone(false);
    const result = await boundedRead((signal) => client.putAdminLimits({ sourceId, limits: changed, expectedVersion: draft.version }, signal));
    busy.current = false;
    setSaving(false);
    if (result.ok) {
      const { version } = result.value;
      // what was typed since, after looking at another source, stays and stands on what this save made
      keep((now) => (now === draft ? { ...draft, savedAs: version } : now?.version === draft.version ? { ...now, version } : now));
      setDone(true);
      saved(version);
    } else if (isRefused(result.failure) || result.failure.code === 'NOT_FOUND') {
      keep(undefined);
      refused(result.failure);
    } else if (isServerFailure(result.failure) && result.failure.code === 'CONFLICT' && result.failure.details?.reason === undefined) conflicted();
    else setFailure(result.failure);
  };
  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {failure === undefined ? null : <FailureBox failure={failure} prefix="Could not save the limits. " retry={{ name: RETRY_NAMES.saveLimits, run: () => void submit() }} />}
      <div className="budget-limit-list">
        {answer.limits.map((limit) => (
          <LimitRow
            key={limit.key}
            limit={limit}
            text={texts[limit.key]}
            error={errors[limit.key]}
            edited={edited.has(limit.key)}
            // what a read is about to replace takes no typing
            busy={saving || reading}
            type={(text) => {
              setDone(false);
              // typing after a save whose read failed begins a draft of its own, which a later read does not drop
              const { savedAs, ...standing } = draft ?? { version: answer.version };
              keep({ ...standing, version: savedAs ?? standing.version, texts: { ...texts, [limit.key]: text } });
            }}
          />
        ))}
      </div>
      <div className="budget-actions">
        <button type="submit" className="primary" aria-disabled={saving || reading || stale} aria-busy={saving}>
          Save changes
        </button>
        <button
          type="button"
          className="secondary"
          aria-disabled={saving}
          onClick={() => {
            if (busy.current) return;
            setFailure(undefined);
            discard();
          }}
        >
          Discard
        </button>
        <span role="status">{saving ? 'Saving…' : done ? 'Saved' : ''}</span>
      </div>
    </form>
  );
}

function Version({ saved }: { readonly saved: AdminLimitVersion }) {
  const first = saved.changes.some((change) => change.from === null);
  return (
    <ChangeRow className="budget-version" tabIndex={-1} label={`v${saved.version}`} by={saved.updatedBy} at={saved.updatedAt}>
      {first ? <li>First saved version</li> : null}
      {saved.changes.length === 0 ? <li>No limit changed</li> : null}
      {saved.changes.map(({ key, from, to }) => (
        <li key={key}>
          {LIMITS[key].short} {from === null ? '' : `${LIMITS[key].format(from)} → `}
          {LIMITS[key].format(to)}
        </li>
      ))}
    </ChangeRow>
  );
}

/** A refusal takes away what was read, so it is never kept as the last answer. */
const isRefused = (failure: ApiFailure) => failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED';

interface HistoryProps {
  readonly sourceId: string;
  readonly newest: AdminLimitsResponse['history'];
  /** Told of an answer that says nothing more may be shown here. */
  readonly refused: (failure: ApiFailure) => void;
  readonly reload: () => void;
  /** Set where the person asked for the history to be read again: it is drawn anew and its heading takes the focus. */
  readonly refocus: RefObject<boolean>;
}

function History({ sourceId, newest, refused, reload, refocus }: HistoryProps) {
  const client = useApiClient();
  const [pages, setPages] = useState(newest);
  const [failure, setFailure] = useState<ApiFailure>();
  const [reading, setReading] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const list = useRef<HTMLOListElement>(null);
  const firstNew = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (firstNew.current === undefined) return;
    (list.current?.children[firstNew.current] as HTMLElement | undefined)?.focus();
    firstNew.current = undefined;
  }, [pages]);
  useEffect(() => () => pending.current?.abort(), []);
  const heading = useRef<HTMLHeadingElement>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    heading.current?.focus();
  }, [refocus]);
  const expired = failure?.code === 'CURSOR_INVALIDATED';
  useLayoutEffect(() => {
    if (expired) reloadButton.current?.focus();
  }, [expired]);
  const older = async (cursor: string) => {
    if (reading) return;
    const controller = new AbortController();
    pending.current = controller;
    setReading(true);
    const result = await boundedRead((own) => client.getAdminLimits(sourceId, own, cursor), controller.signal);
    if (controller.signal.aborted) return;
    setReading(false);
    if (!result.ok) {
      if (isRefused(result.failure) || result.failure.code === 'NOT_FOUND') refused(result.failure);
      else setFailure(result.failure);
      return;
    }
    setFailure(undefined);
    firstNew.current = pages.items.length;
    setPages({ items: [...pages.items, ...result.value.history.items], nextCursor: result.value.history.nextCursor });
  };
  const cursor = pages.nextCursor;
  return (
    <section className="budget-card" aria-labelledby="budget-history-title">
      <h2 id="budget-history-title" ref={heading} tabIndex={-1}>
        Change history
      </h2>
      {pages.items.length === 0 ? (
        <p>No change has been saved.</p>
      ) : (
        <>
          <ol className="change-list" ref={list}>
            {pages.items.map((saved) => (
              <Version key={saved.version} saved={saved} />
            ))}
          </ol>
          {expired ? (
            <div className="failure-box" role="alert">
              <p>The history must be reloaded.</p>
              <button
                type="button"
                className="secondary"
                ref={reloadButton}
                onClick={() => {
                  refocus.current = true;
                  reload();
                }}
              >
                Reload history
              </button>
            </div>
          ) : (
            <>
              {failure === undefined || cursor === null ? null : <FailureBox failure={failure} prefix="Showing the last answer." retry={{ name: RETRY_NAMES.budgetHistory, run: () => void older(cursor) }} />}
              {cursor === null ? null : (
                <button type="button" className="secondary" aria-disabled={reading} onClick={() => void older(cursor)}>
                  Show older
                </button>
              )}
            </>
          )}
        </>
      )}
      <p className="budget-note">Limits can be lowered or raised up to the product ceiling. A change applies to new requests only and is recorded in the audit log.</p>
    </section>
  );
}

interface LimitsProps {
  readonly sourceId: string;
  readonly picker: ReactNode;
  readonly gone: (sourceId: string) => void;
  readonly draft: LimitDraft | undefined;
  readonly keep: Keep;
  /** The newest version a save of this source has answered, however long after the person looked away. */
  readonly stored: number | undefined;
  readonly store: (version: number) => void;
}

function Limits({ sourceId, picker, gone, draft, keep, stored, store }: LimitsProps) {
  const client = useApiClient();
  const expansions = useExpandStoreWhenProvided();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminLimits(sourceId, own), signal), [client, sourceId]);
  const { state, reload } = useRequest(load);
  const { reloadMe, reloadSources, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure !== undefined && isRefused(failure);
  // a refusal takes away what was read; any other failure leaves the last answer on screen
  const withdrawn = refused || failure?.code === 'NOT_FOUND';
  const shown = withdrawn ? undefined : answer;
  const historyFocus = useRef(false);
  const refuse = useCallback(
    (reason: ApiFailure) => {
      if (reason.code === 'NOT_FOUND') gone(sourceId);
      else refuseAdminRead?.(reason);
    },
    [gone, refuseAdminRead, sourceId],
  );
  const loading = state.phase === 'loading';
  useLayoutEffect(() => {
    if (!loading && failure !== undefined && (isRefused(failure) || failure.code === 'NOT_FOUND')) refuse(failure);
  }, [failure, loading, refuse]);
  // what was typed stands until a read holds what was saved; after Reload it moves onto what was read
  const over = draft?.savedAs !== undefined && shown !== undefined && shown.version >= draft.savedAs;
  const moved = draft?.moveAfter !== undefined && shown !== undefined && shown !== draft.moveAfter ? movedOnto(shown, draft) : undefined;
  // nothing left that differs is nothing typed
  const emptied = moved !== undefined && Object.keys(moved.texts).length === 0;
  const held = over || emptied ? undefined : (moved ?? draft);
  // kept at once, so that a later read moves nothing the person has not asked for
  useLayoutEffect(() => {
    if (moved !== undefined) keep((now) => (now === draft ? (emptied ? undefined : moved) : now));
  }, [draft, emptied, keep, moved]);
  const stale = held !== undefined && shown !== undefined && (held.conflict === true || (shown.version > held.version && readDraft(shown.limits, held.texts).edited.size > 0));
  // the history of the other person's version, shown beside the values the page was opened with
  const [theirs, setTheirs] = useState<{ readonly of: AdminLimitsResponse; readonly history: AdminLimitsResponse['history'] }>();
  const newer = theirs !== undefined && theirs.of === shown ? theirs.history : undefined;
  const newest = () => {
    // limits may be lower or higher than what this session remembers or was told
    expansions?.forgetCeiling(sourceId);
    reload();
    // the sources state limits of their own, which other pages show
    reloadSources();
  };
  // a save made before this source was looked away from may be answered after it was read again
  const awaited = useRef<number | undefined>(undefined);
  const behind = stored !== undefined && shown !== undefined && shown.version < stored && !loading;
  useLayoutEffect(() => {
    if (!behind || awaited.current === stored) return;
    awaited.current = stored;
    reload();
  }, [behind, stored, reload]);
  const conflicted = () => {
    keep((now) => (now === undefined ? undefined : { ...now, conflict: true }));
    if (shown === undefined) return;
    void boundedRead((signal) => client.getAdminLimits(sourceId, signal)).then((result) => {
      if (result.ok) setTheirs({ of: shown, history: result.value.history });
      else if (isRefused(result.failure) || result.failure.code === 'NOT_FOUND') refuse(result.failure);
    });
  };
  const form = useRef<HTMLElement>(null);
  // the button pressed leaves the page, so the focus goes to the first value the person had changed
  const focusFirst = () => (form.current?.querySelector<HTMLInputElement>('[data-unsaved] input') ?? form.current?.querySelector('input'))?.focus();
  return (
    <div className="budget-columns">
      <section ref={form} className="budget-card" aria-labelledby="budget-title">
        {stale ? (
          <div className="budget-conflict" role="alert">
            <strong>Changed elsewhere</strong>
            <p>Someone else changed these limits since you opened them. Reload to see their version; your changes are kept below.</p>
            <button
              type="button"
              className="primary"
              aria-disabled={loading}
              onClick={() => {
                if (loading) return;
                focusFirst();
                keep({ ...held, moveAfter: shown });
                newest();
              }}
            >
              Reload
            </button>
          </div>
        ) : null}
        {picker}
        {failure === undefined ? null : <FailureBox failure={failure} {...(shown === undefined ? {} : { prefix: 'Showing the last answer.' })} retry={{ name: RETRY_NAMES.limits, run: refused ? reloadMe : reload }} />}
        {shown !== undefined ? (
          <LimitForm
            sourceId={sourceId}
            answer={shown}
            draft={held}
            keep={keep}
            reading={loading}
            stale={stale}
            conflicted={conflicted}
            discard={() => {
              keep(undefined);
              if (stale) newest();
            }}
            refused={refuse}
            saved={(version) => {
              awaited.current = version;
              newest();
              store(version);
            }}
          />
        ) : failure === undefined ? (
          <p role="status">Loading</p>
        ) : null}
      </section>
      {shown === undefined || loading ? null : <History key={newer === undefined ? 'read' : 'newer'} sourceId={sourceId} newest={newer ?? shown.history} refused={refuse} reload={reload} refocus={historyFocus} />}
    </div>
  );
}

interface PickerProps {
  readonly sources: readonly SourceSummary[];
  readonly chosen: SourceSummary;
  readonly choose: (id: string) => void;
  /** Set where the person has just chosen here: the picker is drawn anew with the source's limits and takes the focus back. */
  readonly refocus: RefObject<boolean>;
}

function SourcePicker({ sources, chosen, choose, refocus }: PickerProps) {
  const picker = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    picker.current?.focus();
  }, [refocus]);
  return (
    <div className="budget-source">
      <h2 id="budget-title">
        <label htmlFor="budget-source">Limits for</label>
      </h2>
      <select
        id="budget-source"
        ref={picker}
        className="select-control"
        value={chosen.id}
        onChange={(event) => {
          refocus.current = true;
          choose(event.target.value);
        }}
      >
        {sources.map((source) => (
          <option key={source.id} value={source.id}>
            {source.alias}
          </option>
        ))}
      </select>
    </div>
  );
}

export function AdminBudgets() {
  const shell = useShellData();
  const { me, sources, reloadMe, reloadSources, adminRefusal } = shell;
  const allowed = useAdministrationWhenProvided();
  const { state: target } = useLocation();
  const [choice, choose] = useState<string | undefined>(() =>
    typeof target === 'object' && target !== null && 'sourceId' in target && typeof target.sourceId === 'string' ? target.sourceId : undefined,
  );
  const refocus = useRef(false);
  const [left, setLeft] = useState<readonly string[]>([]);
  // kept by source, so that looking at another one loses nothing that was typed
  const [drafts, setDrafts] = useState<Readonly<Record<string, LimitDraft | undefined>>>({});
  const [stored, setStored] = useState<Readonly<Record<string, number | undefined>>>({});
  const gone = useCallback(
    (sourceId: string) => {
      setLeft((before) => (before.includes(sourceId) ? before : [...before, sourceId]));
      // the sidebar and the other pages hold the source too: they are told by reading again who the person is and what they see
      reloadMe();
      reloadSources();
    },
    [reloadMe, reloadSources],
  );
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.limits, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  const listed = overviewSources(shell)?.filter((source) => !left.includes(source.id));
  const failure = retainedFailure(sources);
  const chosen = listed?.find((source) => source.id === choice) ?? listed?.[0];
  return (
    <>
      <PageHeading
        title="Query budgets"
        source={null}
        focused
        {...(chosen?.synthetic === true ? { tag: 'Synthetic data' } : {})}
        description="Limits that protect the production graph. Every read is held to them, including Ask and the assistant."
      />
      {left.length === 0 ? null : <p role="status">A source is no longer available to you.</p>}
      {me.data.sources.length === 0 || listed?.length === 0 ? <p>No sources granted</p> : null}
      {me.data.sources.length > 0 && listed === undefined ? (
        failure === undefined ? <p role="status">{COPY.loadingSources}</p> : <FailureBox failure={failure} retry={{ name: RETRY_NAMES.sources, run: reloadSources }} />
      ) : null}
      {listed === undefined || chosen === undefined ? null : <Limits key={chosen.id} sourceId={chosen.id} stored={stored[chosen.id]} store={(version) => setStored((held) => ({ ...held, [chosen.id]: version }))} gone={gone} draft={drafts[chosen.id]} keep={(next) => setDrafts((held) => ({ ...held, [chosen.id]: typeof next === 'function' ? next(held[chosen.id]) : next }))} picker={<SourcePicker sources={listed} chosen={chosen} choose={choose} refocus={refocus} />} />}
    </>
  );
}
