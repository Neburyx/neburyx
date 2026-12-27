import { useEffect, useState } from 'react';
import type { AgentPlanResponse, AgentRunStatusResponse } from '@neburyx/contracts';
import { AgentAlert, AgentNotice } from './banner.js';
import { AGENT_COPY, CANCELLING_CHIP, STATE_CHIPS, elapsedOf, fixedPlanLine, readsLine } from './copy.js';
import { durationText, shownElapsedMs, type ElapsedAnchor } from './run-elapsed.js';
import { LOST_CONTACT_AFTER, type CancelState, type DrawnContinuation, type RunSession } from './run-session.js';
import { ContinuationCard } from './continuation-card.js';
import { AgentFoot } from './foot.js';
import { StepsList } from './steps-list.js';

/** How often the shown elapsed time is drawn again between two reads of the status. */
const TICK_MS = 250;

/** The elapsed time to show now: the server's value, advanced by the local clock while the run is running, never backwards, never past the limit. */
function useShownElapsed(session: RunSession, anchor: ElapsedAnchor | undefined, advancing: boolean, limitMs: number): number | undefined {
  const [now, setNow] = useState(() => session.now());
  useEffect(() => {
    if (!advancing) return undefined;
    const timer = setInterval(() => setNow(session.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [session, advancing]);
  return anchor === undefined ? undefined : shownElapsedMs(anchor, Math.max(now, anchor.atMs), advancing, limitMs);
}

/** The budget used, each figure the server's with its label. A status that sends nothing of what was used draws no box: nothing is shown as zero. */
function BudgetBox({ status, elapsed }: { readonly status: AgentRunStatusResponse; readonly elapsed: number | undefined }) {
  const { elapsedMs, usage: { reads, timeMs } } = status;
  if (reads.used === undefined || elapsedMs === undefined) return null;
  return (
    <section className="agent-box">
      <p className="agent-label">{AGENT_COPY.budgetHeading}</p>
      <p className="agent-figures">
        {readsLine(reads.used, reads.limit)}
        {' · '}
        {`Time ${elapsedOf(elapsed ?? elapsedMs, timeMs.limit)}`}
      </p>
      <div className="agent-bar" aria-hidden="true">
        <span style={{ width: `${reads.limit === 0 ? 0 : Math.min(100, (reads.used / reads.limit) * 100)}%` }} />
      </div>
    </section>
  );
}

/** A run going or waiting: the state, the elapsed time against the limit, Cancel, the plan's steps and the budget used. */
export function RunView({
  session,
  status,
  anchor,
  failedPolls,
  cancel,
  plan,
  continuation,
}: {
  readonly session: RunSession;
  readonly status: AgentRunStatusResponse | undefined;
  readonly anchor: ElapsedAnchor | undefined;
  readonly failedPolls: number;
  readonly cancel: CancelState;
  readonly plan: AgentPlanResponse | undefined;
  readonly continuation?: DrawnContinuation | undefined;
}) {
  const limitMs = status?.usage.timeMs.limit ?? 0;
  const advancing = status?.state === 'running' && failedPolls === 0;
  const elapsed = useShownElapsed(session, anchor, advancing, limitMs);
  const notCurrent = failedPolls > 0;
  const cancelling = cancel === 'pending' || cancel === 'cancelling';
  const chip = cancelling ? CANCELLING_CHIP : STATE_CHIPS[status?.state ?? 'running'];
  const timeText = elapsed === undefined ? undefined : notCurrent ? `${durationText(elapsed)} · ${AGENT_COPY.notCurrent}` : elapsedOf(elapsed, limitMs);
  return (
    <>
      <div className="agent-body" aria-busy={status === undefined}>
        <div className="agent-run-head">
          <span className={`agent-chip agent-chip-${status?.state ?? 'running'}`}>{chip}</span>
          {timeText === undefined ? null : <span className="agent-time">{timeText}</span>}
          <button type="button" className="secondary agent-cancel" disabled={cancelling} onClick={() => session.cancel()}>
            {cancelling ? AGENT_COPY.cancellingButton : AGENT_COPY.cancel}
          </button>
        </div>
        {cancelling ? <AgentNotice text={AGENT_COPY.cancellingNotice} /> : null}
        {cancel === 'failed' ? <AgentAlert tone="red" text={AGENT_COPY.cancelFailed} /> : null}
        {failedPolls >= LOST_CONTACT_AFTER ? <AgentAlert tone="amber" text={AGENT_COPY.lostContact} action={{ label: AGENT_COPY.checkAgain, onPress: () => session.checkAgain() }} /> : null}
        <p className="agent-note">{fixedPlanLine(plan?.version)}</p>
        <p className="visually-hidden" aria-live="polite">
          {status?.state === 'waiting' ? AGENT_COPY.stepWaiting : ''}
        </p>
        {status === undefined ? null : (
          <StepsList
            steps={status.steps}
            going
            notCurrent={notCurrent}
            {...(status.state === 'waiting' && continuation !== undefined ? { waiting: <ContinuationCard session={session} continuation={continuation} /> } : {})}
          />
        )}
        {status === undefined ? null : <BudgetBox status={status} elapsed={elapsed} />}
      </div>
      <AgentFoot />
    </>
  );
}
