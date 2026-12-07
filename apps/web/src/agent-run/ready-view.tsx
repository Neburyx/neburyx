import { useMemo } from 'react';
import type { AgentPlanResponse } from '@neburyx/contracts';
import { useClientState, useVisibleGraph } from '../state/context.js';
import { drawnKeys } from '../state/loaded-graph.js';
import { useStoreSelector } from '../state/store.js';
import { AgentAlert } from './banner.js';
import { AGENT_COPY, NOTHING_LOADED, nothingSendableText, REFUSAL_WORDS, limitsLine, planLine, startSourceText } from './copy.js';
import type { RunSession, StartRefusal } from './run-session.js';
import { startSourceOf, type StartSource } from './run-start.js';
import { AgentFoot } from './foot.js';
import { StepsList } from './steps-list.js';

const NOT_STARTED = 'not run' as const;

/** The plan as it stands before Start: each step pending, in the server's order. */
function PlanOutline({ plan }: { readonly plan: AgentPlanResponse }) {
  const steps = plan.steps.map((step) => ({ key: step.key, producesLeads: step.producesLeads, state: NOT_STARTED }));
  return (
    <section className="agent-plan">
      <p className="agent-plan-line">{planLine(plan.version, plan.steps.length)}</p>
      <StepsList steps={steps} going />
      <div className="agent-box">
        <p className="agent-label">{AGENT_COPY.limitsHeading}</p>
        <p className="agent-figures">{limitsLine(plan.limits.reads, plan.limits.timeMs)}</p>
      </div>
    </section>
  );
}

function StartsFrom({ source }: { readonly source: StartSource }) {
  if (source.kind === 'ready') {
    const words = startSourceText(source.origin, source.keys.length, source.sendable);
    return (
      <section className="agent-starts">
        <p className="agent-label">{AGENT_COPY.startsFrom}</p>
        <p className="agent-strong">{words.line}</p>
        {words.note === undefined ? null : <p className="agent-note">{words.note}</p>}
      </section>
    );
  }
  const words = source.kind === 'nothing-loaded' ? NOTHING_LOADED : nothingSendableText(source.origin, source.selected);
  return (
    <section className="agent-starts">
      <p className="agent-label">{AGENT_COPY.startsFrom}</p>
      <p className="agent-strong">{words.line}</p>
      <p className="agent-note">{words.note}</p>
    </section>
  );
}

function RefusalBanner({ refusal, onShowRun }: { readonly refusal: StartRefusal; readonly onShowRun: (runId: string) => void }) {
  const words = REFUSAL_WORDS[refusal.kind];
  const runId = refusal.kind === 'run-in-progress' ? refusal.runId : undefined;
  return <AgentAlert tone={words.tone} text={words.text} {...(runId === undefined ? {} : { action: { label: AGENT_COPY.showThatRun, onPress: () => onShowRun(runId) } })} />;
}

/** Before a run: what it will look at, the plan and the server's limits, and Start. A refusal keeps this view and says why; Start stays on only where trying again can help. */
export function ReadyView({
  session,
  plan,
  starting,
  refusal,
}: {
  readonly session: RunSession;
  readonly plan: AgentPlanResponse | undefined;
  readonly starting: boolean;
  readonly refusal: StartRefusal | undefined;
}) {
  const state = useClientState();
  const graph = useVisibleGraph();
  const selection = useStoreSelector(state.presentation.view, (view) => view.selection);
  const mask = useStoreSelector(state.mask, (held) => held);
  const sourceId = useStoreSelector(state.investigation, (held) => held.sourceId);
  const source = useMemo(() => (sourceId === null ? ({ kind: 'nothing-loaded' } as const) : startSourceOf([...drawnKeys(graph)], selection, sourceId)), [graph, selection, sourceId]);
  const blocked = refusal !== undefined && !REFUSAL_WORDS[refusal.kind].retry;
  const canStart = source.kind === 'ready' && sourceId !== null && !starting && !blocked;
  return (
    <>
      <div className="agent-body">
        <p className="agent-intro">{AGENT_COPY.intro}</p>
        {refusal === undefined ? null : <RefusalBanner refusal={refusal} onShowRun={(runId) => session.showRun(runId)} />}
        <StartsFrom source={source} />
        {plan === undefined ? null : <PlanOutline plan={plan} />}
      </div>
      <AgentFoot>
        {source.kind === 'nothing-loaded' || source.kind === 'nothing-sendable' ? null : (
          <button
            type="button"
            className="primary"
            disabled={!canStart}
            onClick={() => {
              if (source.kind !== 'ready' || sourceId === null) return;
              session.start({ sourceId, selection: [...source.keys], mask });
            }}
          >
            {starting ? AGENT_COPY.starting : AGENT_COPY.start}
          </button>
        )}
      </AgentFoot>
    </>
  );
}
