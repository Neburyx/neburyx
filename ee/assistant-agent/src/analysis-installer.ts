import './tracing-guard-load.js';
import type { StarterOptions } from '@neburyx-kit/agent-kit';
import type { AnalysisRoles } from '@neburyx/contracts';
import { analysisFindings } from './analysis-findings.js';
import { analysisOffer } from './analysis-offer.js';
import type { HostDispatch } from './host-dispatch.js';
import type { ReadRecord } from './read-record.js';
import type { createCoverageStore } from './starter-coverage.js';
import { starterAnalysisTools, type AnalysisInputResult, type AnalysisToolName, type AnalysisPolicy, type AnalysisSettings, type StarterAnalysisOptions, type StarterAnalysisTools } from './starter-analysis.js';
import type { ElementRefs } from '@neburyx/contracts';

/** What one input read of the turn is given: the one signal the turn stops on, the charge of a gate read to the turn's and the run's ceilings (which also holds one of the concurrent-read slots until `release`), the references earlier registered reads returned, and the roles the mapping declares for the bound source, read when the step starts. */
export interface InputAccess {
  readonly signal: AbortSignal;
  readonly charge: () => boolean;
  readonly release: () => void;
  readonly recorded: ElementRefs;
  readonly roles: AnalysisRoles;
  /** The tool the input is read for: `shared_identifiers` leaves out the identifiers on the mapping's stop list, the other tools read every element. */
  readonly tool: AnalysisToolName;
}

const NO_ROLES: AnalysisRoles = { actors: [], identifiers: [], relationships: [], intermediaries: [] };

export interface AnalysisInstallOptions {
  readonly dispatch: Pick<HostDispatch, 'addTool' | 'signal' | 'admitInputRead' | 'stopReason'>;
  readonly sourceId: string;
  /** The roles the mapping declares for a source, read when the request is bound; absent, only the tools that need no role are installed. */
  readonly analysisRoles: ((sourceId: string) => AnalysisRoles) | undefined;
  readonly settings: AnalysisSettings;
  readonly policy: AnalysisPolicy;
  /** Reads the turn's input through the gate and builds its projection. */
  readonly readInput: (access: InputAccess) => Promise<AnalysisInputResult>;
  /** The references the turn holds when an input is read: the host builds them at each call, so a read the turn no longer holds is not in them. */
  readonly record: Pick<ReadRecord, 'refs'>;
  readonly coverage: Pick<ReturnType<typeof createCoverageStore>, 'stage'>;
  readonly roles: StarterAnalysisOptions['roles'];
  readonly clock?: () => number;
  readonly runner?: StarterAnalysisOptions['runner'];
  readonly onCollision?: StarterOptions['onCollision'];
  /** Each installed tool also gives its result's typed, value-free findings on the step's answer, as an agent run's plan reads them; a turn of the Assistant has none. */
  readonly findings?: boolean;
}

export interface AnalysisInstall {
  readonly tools: StarterAnalysisTools;
  /** The names of the tools the source's roles allow and the dispatch took. */
  readonly installed: readonly (keyof StarterAnalysisTools)[];
}

const NAMES = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'] as const;

/**
 * Binds the analysis tools to one request's dispatch: the mapping's roles for the bound source decide which of the four are installed, and no other is registered, so a call by name to one that is not installed is the dispatch's own `not-offered` refusal and reads nothing.
 * The tools share the turn's read record and coverage store and stop on the dispatch's one signal; each gate read of an input is admitted by the dispatch, which holds a concurrent-read slot for it. The roles are read here for the offer, and again at each input read for the projection, so a reloaded mapping changes the next request's offer and the roles of the next input read.
 */
export function installAnalysisTools(options: AnalysisInstallOptions): AnalysisInstall {
  const { dispatch } = options;
  const offer = analysisOffer(options.analysisRoles?.(options.sourceId));
  const tools = starterAnalysisTools({
    settings: options.settings,
    policy: options.policy,
    readInput: (_control, tool) => {
      const held: { release?: () => void } = {};
      const charge = (): boolean => {
        held.release = dispatch.admitInputRead();
        return held.release !== undefined;
      };
      return options.readInput({ signal: dispatch.signal, charge, release: () => held.release?.(), recorded: options.record.refs(), roles: options.analysisRoles?.(options.sourceId) ?? NO_ROLES, tool });
    },
    stageCoverage: options.coverage.stage,
    roles: options.roles,
    signal: dispatch.signal,
    stopped: dispatch.stopReason,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.runner === undefined ? {} : { runner: options.runner }),
  });
  const installed = NAMES.filter((name) => offer[name] && dispatch.addTool(options.findings === true ? { ...tools[name], findings: analysisFindings(name) } : tools[name], options.onCollision === undefined ? {} : { onCollision: options.onCollision }));
  return { tools, installed };
}
