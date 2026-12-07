import type { ReactNode } from 'react';
import type { AgentRunStatusResponse } from '@neburyx/contracts';
import { AGENT_COPY, CALL_NOT_RUN_WORDS, phaseCountText, STEP_REASON_WORDS, STEP_STATE_WORDS, stepNameOf } from './copy.js';

type Step = AgentRunStatusResponse['steps'][number];

/** How one phase is drawn: `pending` is a phase not started while the run still goes, which the server reports as not run with no reason; a stopped phase is drawn as not run. */
export type StepMark = Exclude<Step['state'], 'stopped'> | 'pending';

export const stepMarkOf = (step: Step, going: boolean): StepMark => {
  if (step.state === 'stopped') return 'not run';
  return step.state === 'not run' && step.reason === undefined && going ? 'pending' : step.state;
};

/** The detail line of a phase: its count with its unit and label where it has one, or the words of its state; a phase that did not run, was refused, failed or was stopped has no count. While contact is lost, a phase still going is marked not current. Nothing is derived on the client. */
export function stepDetailOf(step: Step, going: boolean, notCurrent: boolean): string | undefined {
  const count = step.count === undefined ? undefined : phaseCountText(step.key, step.count, step.state === 'running');
  const detail = detailOf(step, stepMarkOf(step, going), count);
  if (detail === undefined) return undefined;
  return notCurrent && (step.state === 'running' || step.state === 'waiting') ? `${detail} · ${AGENT_COPY.notCurrent}` : detail;
}

function detailOf(step: Step, mark: StepMark, count: string | undefined): string | undefined {
  switch (mark) {
    case 'pending':
      return undefined;
    case 'not run':
      if (step.state === 'stopped') return STEP_STATE_WORDS.stopped;
      return step.reason === undefined ? STEP_STATE_WORDS['not run'] : STEP_REASON_WORDS[step.reason];
    case 'waiting':
    case 'refused':
    case 'failed':
      return STEP_STATE_WORDS[mark];
    case 'partial':
      return count ?? STEP_STATE_WORDS.partial;
    case 'running':
    case 'done':
      return count;
    default: {
      const unreachable: never = mark;
      return unreachable;
    }
  }
}

/** The calls of a phase that did not run, each by its pattern's label, or the phase's name where the label is not given, with why and the frame's sentence. */
function NotRunCalls({ step }: { readonly step: Step }) {
  if (step.notRun === undefined) return null;
  return step.notRun.map((call) => {
    const words = CALL_NOT_RUN_WORDS[call.reason];
    return (
      <span key={call.position} className="agent-step-call">
        <span className="agent-step-detail">{`${call.label ?? stepNameOf(step.key)} · ${words.line}`}</span>
        {words.sentence === undefined ? null : <span className="agent-step-call-sentence">{words.sentence}</span>}
      </span>
    );
  });
}

/** The plan's steps in the server's order, each with a mark and words for its state, and the calls of a phase that did not run; read-only. `waiting` is drawn under the first phase that waits. A phase none of whose calls ran is told by its calls' lines alone. */
export function StepsList({ steps, going, notCurrent = false, waiting }: { readonly steps: readonly Step[]; readonly going: boolean; readonly notCurrent?: boolean; readonly waiting?: ReactNode }) {
  const waitingAt = waiting === undefined ? -1 : steps.findIndex((step) => step.state === 'waiting');
  return (
    <ol className="agent-steps" aria-label={AGENT_COPY.stepsLabel}>
      {steps.map((step, index) => {
        const mark = stepMarkOf(step, going);
        const detail = step.state === 'not run' && step.notRun !== undefined ? undefined : stepDetailOf(step, going, notCurrent);
        return (
          <li key={`${step.key}-${index}`} className={`agent-step agent-step-${mark.replace(' ', '-')}`}>
            <span className="agent-step-mark" aria-hidden="true" />
            <span className="agent-step-name">{stepNameOf(step.key)}</span>
            {detail === undefined ? null : <span className="agent-step-detail">{detail}</span>}
            <NotRunCalls step={step} />
            {index === waitingAt ? (
              <div className="agent-slot" data-agent-slot="heavy-step">
                {waiting}
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
