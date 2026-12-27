import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentRunStatusResponse } from '@neburyx/contracts';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { formatNumber } from '../workspace/scope-text.js';
import { AgentNotice } from './banner.js';
import { AGENT_COPY, CAUSE_WORDS, CHECKED_LIST_AFTER_STOP, FOUND_NOTHING_WORDS, leadsHeadline, STATE_CHIPS, endCountsLine, limitSentence, stepsRanLine, unfinishedPhasesLine, type EndWords } from './copy.js';
import { AgentFoot } from './foot.js';
import { durationText } from './run-elapsed.js';
import type { DrawnLeads, RunSession } from './run-session.js';
import type { RunViewEntries, RunViewEntryName, RunViewFeet } from './run-view-entries.js';
import { isCompleted, leadStepCompleted } from './run-steps.js';
import { StepsList } from './steps-list.js';
import { FAILURE_WORDS } from '../leads/copy.js';

type Status = AgentRunStatusResponse;
export type EndTab = RunViewEntryName | 'steps';

/** Whether an ended run has leads to show: a finished run, or a run that reached a limit after its lead step completed and whose result released its leads. */
const offersLeads = (status: Status, leads: DrawnLeads | undefined): boolean =>
  status.state === 'finished' || (status.state === 'limit-reached' && leadStepCompleted(status) && leads?.kind === 'shown');

/** The tabs of an ended run, in their order: Leads where the run has leads and its view is registered, the Checked list where its view is registered, and the Steps. */
function endTabsOf(status: Status, entries: RunViewEntries, leads: DrawnLeads | undefined): readonly EndTab[] {
  const tabs: EndTab[] = [];
  if (offersLeads(status, leads) && entries.has('leads')) tabs.push('leads');
  if (entries.has('checked-list')) tabs.push('checked-list');
  tabs.push('steps');
  return tabs;
}

const TAB_LABELS: { readonly [T in EndTab]: string } = { leads: AGENT_COPY.leads, 'checked-list': AGENT_COPY.checkedList, steps: AGENT_COPY.steps };

/** A label with "partial" beside it where the leads come from a run that reached a limit. */
const partialOf = (label: string, partial: boolean): string => (partial ? `${label} · ${AGENT_COPY.partial}` : label);

/** The endings that can be partial: the page names the phases that did not finish. A run the person stopped, or that failed, has its own words. */
const NAMES_UNFINISHED: ReadonlySet<Status['state']> = new Set(['finished', 'found-nothing', 'limit-reached']);

/** The headline and the sentence of how the run ended, from the one table; the limits are the record's. */
function endWordsOf(status: Status, checkedListShown: boolean, leads: DrawnLeads | undefined): EndWords | undefined {
  const ran = status.steps.filter((step) => isCompleted(step)).length;
  switch (status.state) {
    case 'finished':
      return leads?.kind === 'shown' && leads.shown !== undefined ? { headline: leadsHeadline(leads.shown, leads.moreNotShown), sentence: '' } : undefined;
    case 'found-nothing':
      return FOUND_NOTHING_WORDS;
    case 'cancelled':
    case 'failed': {
      if (status.cause === undefined) return undefined;
      const words = CAUSE_WORDS[status.cause]({ reads: status.usage.reads.limit, timeMs: status.usage.timeMs.limit, steps: status.usage.steps.limit, rows: status.usage.rows.limit });
      return status.cause === 'cancelled-by-user' && checkedListShown ? { ...words, sentence: `${words.sentence} ${CHECKED_LIST_AFTER_STOP}` } : words;
    }
    case 'limit-reached': {
      if (status.cause === undefined) return undefined;
      const words = CAUSE_WORDS[status.cause]({ reads: status.usage.reads.limit, timeMs: status.usage.timeMs.limit, steps: status.usage.steps.limit, rows: status.usage.rows.limit });
      if (!leadStepCompleted(status)) return { headline: words.headline, sentence: limitSentence(ran, 'before-leads') };
      if (leads === undefined) return { headline: words.headline, sentence: '' };
      // the run has no Leads tab to say why, so the leads' own sentence stands here
      if (leads.kind === 'no-longer-valid') return { headline: words.headline, sentence: FAILURE_WORDS['no-longer-valid'].sentence };
      return { headline: words.headline, sentence: limitSentence(ran, leads.kind === 'shown' ? 'leads-shown' : 'leads-not-read') };
    }
    case 'running':
    case 'waiting':
      return undefined;
    default: {
      const unreachable: never = status.state;
      return unreachable;
    }
  }
}

function TabStrip({
  tabs,
  selected,
  onSelect,
  panelId,
  leadsLabel,
}: {
  readonly tabs: readonly EndTab[];
  readonly selected: EndTab;
  readonly onSelect: (tab: EndTab) => void;
  readonly panelId: string;
  readonly leadsLabel: string;
}) {
  const refs = useRef(new Map<EndTab, HTMLButtonElement>());
  const move = (event: KeyboardEvent, index: number): void => {
    const last = tabs.length - 1;
    const target =
      event.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : undefined;
    if (target === undefined) return;
    event.preventDefault();
    const tab = tabs[target];
    if (tab === undefined) return;
    onSelect(tab);
    refs.current.get(tab)?.focus();
  };
  return (
    <div role="tablist" className="agent-tabs" aria-label={AGENT_COPY.title}>
      {tabs.map((tab, index) => (
        <button
          key={tab}
          ref={(element) => {
            if (element === null) refs.current.delete(tab);
            else refs.current.set(tab, element);
          }}
          type="button"
          role="tab"
          id={`${panelId}-tab-${tab}`}
          aria-selected={tab === selected}
          aria-controls={`${panelId}-body`}
          tabIndex={tab === selected ? 0 : -1}
          className={tab === selected ? 'agent-tab agent-tab-selected' : 'agent-tab'}
          onClick={() => onSelect(tab)}
          onKeyDown={(event) => move(event, index)}
        >
          {tab === 'leads' ? leadsLabel : TAB_LABELS[tab]}
        </button>
      ))}
    </div>
  );
}

function TabBody({
  tab,
  status,
  entries,
  investigationId,
  mask,
  offered,
  open,
}: {
  readonly tab: EndTab;
  readonly status: Status;
  readonly entries: RunViewEntries;
  readonly investigationId: string;
  readonly mask: boolean;
  readonly offered: readonly RunViewEntryName[];
  readonly open: (name: RunViewEntryName) => void;
}) {
  if (tab === 'steps') return <StepsList steps={status.steps} going={false} />;
  const Body = entries.get(tab);
  return Body === undefined ? null : <Body investigationId={investigationId} runId={status.runId} mask={mask} offered={offered} open={open} />;
}

export type EndAction = 'leads' | 'checked-list' | 'try-again' | 'run-again';

type Drawn = ReadonlyArray<{ readonly action: EndAction; readonly primary: boolean }>;

/** The buttons of each ending, in the frames' order with the one they draw as primary. */
function drawnActionsOf(status: Status, leads: DrawnLeads | undefined): Drawn {
  // no lead of this result can be shown, now or on another try: what is left is what the frames draw for an ending with no leads
  if (leads?.kind === 'no-longer-valid' && (status.state === 'finished' || status.state === 'limit-reached'))
    return [
      { action: 'checked-list', primary: false },
      { action: 'run-again', primary: true },
    ];
  switch (status.state) {
    case 'finished':
      return [
        { action: 'leads', primary: true },
        { action: 'checked-list', primary: false },
        { action: 'run-again', primary: false },
      ];
    case 'found-nothing':
      return [
        { action: 'checked-list', primary: true },
        { action: 'run-again', primary: false },
      ];
    case 'cancelled':
      return [
        { action: 'checked-list', primary: false },
        { action: 'run-again', primary: false },
      ];
    case 'failed':
      return [
        { action: 'run-again', primary: true },
        { action: 'checked-list', primary: false },
      ];
    case 'limit-reached':
      if (!leadStepCompleted(status))
        return [
          { action: 'checked-list', primary: false },
          { action: 'run-again', primary: true },
        ];
      if (leads?.kind === 'not-read')
        return [
          { action: 'try-again', primary: true },
          { action: 'checked-list', primary: false },
          { action: 'run-again', primary: false },
        ];
      return [
        { action: 'leads', primary: false },
        { action: 'checked-list', primary: false },
        { action: 'run-again', primary: false },
      ];
    case 'running':
    case 'waiting':
      return [];
    default: {
      const unreachable: never = status.state;
      return unreachable;
    }
  }
}

/** The buttons under how a run ended; Show leads and the Checked list only where their tab is offered. Run again is on every ending. */
export function endActionsOf(status: Status, tabs: readonly EndTab[], leads: DrawnLeads | undefined): Drawn {
  return drawnActionsOf(status, leads).filter(({ action }) => (action === 'leads' || action === 'checked-list' ? tabs.includes(action) : true));
}

const ACTION_LABELS: { readonly [A in EndAction]: string } = {
  leads: AGENT_COPY.showLeads,
  'checked-list': AGENT_COPY.checkedList,
  'try-again': AGENT_COPY.tryAgain,
  'run-again': AGENT_COPY.runAgain,
};

/** The Leads tab with the number of leads the result shows, a lower bound where it says more were found; no number where none may be said. */
const leadsTabLabel = (leads: DrawnLeads | undefined): string => (leads?.kind === 'shown' && leads.shown !== undefined ? `${AGENT_COPY.leads} · ${leads.moreNotShown ? '≥ ' : ''}${formatNumber(leads.shown)}` : AGENT_COPY.leads);

/** How a run ended: the state, its elapsed time and the steps that ran, Run again, the words for its cause, and the tabs of what it left; every figure is the server's. */
export function EndView({
  session,
  status,
  entries,
  feet,
  alreadyEnded,
  leads,
}: {
  readonly session: RunSession;
  readonly status: Status;
  readonly entries: RunViewEntries;
  readonly feet?: RunViewFeet;
  readonly alreadyEnded: boolean;
  readonly leads: DrawnLeads | undefined;
}) {
  const state = useClientState();
  const mask = useStoreSelector(state.mask, (held) => held);
  const investigationId = useStoreSelector(state.investigation, (held) => held.id);
  const tabs = endTabsOf(status, entries, leads);
  const [chosen, setChosen] = useState<EndTab | undefined>(undefined);
  const selected = chosen !== undefined && tabs.includes(chosen) ? chosen : (tabs[0] ?? 'steps');
  const words = endWordsOf(status, tabs.includes('checked-list'), leads);
  const panelId = `agent-end-${status.runId}`;
  const choose = (tab: EndTab): void => setChosen(tab);
  const Foot = selected === 'steps' ? undefined : feet?.get(selected);
  // Show leads and the Checked list open their tab: the top then gives way to the tabs, with Run again beside the state.
  const [opened, setOpened] = useState(false);
  const actions = endActionsOf(status, tabs, leads);
  const partialLeads = status.state === 'limit-reached';
  // The pressed button leaves with the row it was in: the focus goes to the tab it opened, or to the panel's heading while the leads are read again, so the keyboard stays in the panel.
  const [focusNext, setFocusNext] = useState<'tab' | 'heading' | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const offered = tabs.filter((tab): tab is RunViewEntryName => tab !== 'steps');
  const openTab = (name: RunViewEntryName): void => {
    choose(name);
    setFocusNext('tab');
  };
  useEffect(() => {
    if (focusNext === undefined) return;
    setFocusNext(undefined);
    const tab = document.getElementById(`${panelId}-tab-${selected}`);
    const heading = root.current?.closest('.agent-panel')?.querySelector<HTMLElement>('.agent-title');
    (focusNext === 'tab' ? (tab ?? root.current?.querySelector<HTMLElement>('.agent-tab-body')) : heading)?.focus();
  }, [focusNext, panelId, selected]);
  const press = (action: EndAction): void => {
    if (action === 'run-again') session.runAgain();
    else if (action === 'try-again') {
      session.readLeadsAgain();
      setFocusNext('heading');
    } else {
      choose(action);
      setOpened(true);
      setFocusNext('tab');
    }
  };
  return (
    <>
      <div className="agent-body" ref={root}>
        {alreadyEnded ? <AgentNotice text={AGENT_COPY.alreadyEnded} /> : null}
        <div className="agent-run-head">
          <span className={`agent-chip agent-chip-${status.state}`}>{STATE_CHIPS[status.state]}</span>
          <span className="agent-time">{stepsRanLine(status.elapsedMs === undefined ? undefined : durationText(status.elapsedMs), status.state, status.steps, status.partial)}</span>
          {opened ? (
            <button type="button" className="secondary" onClick={() => session.runAgain()}>
              {AGENT_COPY.runAgain}
            </button>
          ) : null}
        </div>
        {opened ? null : (
          <>
            {words === undefined ? null : (
              <>
                <p className="agent-headline">{words.headline}</p>
                {words.sentence === '' ? null : <p className="agent-sentence">{words.sentence}</p>}
              </>
            )}
            {status.state === 'finished' ? <p className="agent-sentence">{endCountsLine(status.steps, tabs.includes('checked-list'))}</p> : null}
            {NAMES_UNFINISHED.has(status.state) && unfinishedPhasesLine(status.steps) !== '' ? <p className="agent-sentence">{unfinishedPhasesLine(status.steps)}</p> : null}
            <div className="agent-actions">
              {actions.map(({ action, primary }) => (
                <button key={action} type="button" className={primary ? 'primary' : 'secondary'} onClick={() => press(action)}>
                  {action === 'leads' ? partialOf(ACTION_LABELS[action], partialLeads) : ACTION_LABELS[action]}
                </button>
              ))}
            </div>
          </>
        )}
        {investigationId === null ? null : tabs.length === 1 ? (
          <div className="agent-tab-body" tabIndex={-1}>
            <TabBody tab={selected} status={status} entries={entries} investigationId={investigationId} mask={mask} offered={offered} open={openTab} />
          </div>
        ) : (
          <>
            <TabStrip tabs={tabs} selected={selected} onSelect={choose} panelId={panelId} leadsLabel={partialOf(leadsTabLabel(leads), partialLeads)} />
            <div role="tabpanel" id={`${panelId}-body`} aria-labelledby={`${panelId}-tab-${selected}`} className="agent-tab-body">
              <TabBody tab={selected} status={status} entries={entries} investigationId={investigationId} mask={mask} offered={offered} open={openTab} />
            </div>
          </>
        )}
      </div>
      <AgentFoot note={Foot === undefined || investigationId === null ? undefined : <Foot investigationId={investigationId} runId={status.runId} mask={mask} />} />
    </>
  );
}
