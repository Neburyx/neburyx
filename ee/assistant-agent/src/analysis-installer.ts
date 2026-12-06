import './tracing-guard-load.js';
import type { StarterOptions } from '@neburyx-kit/agent-kit';
import type { AnalysisRoles } from '@neburyx/contracts';
import { analysisOffer } from './analysis-offer.js';
import type { HostDispatch } from './host-dispatch.js';
import type { ReadRecord } from './read-record.js';
import type { createCoverageStore } from './starter-coverage.js';
import { starterAnalysisTools, type AnalysisInputResult, type AnalysisPolicy, type AnalysisSettings, type StarterAnalysisOptions, type StarterAnalysisTools } from './starter-analysis.js';
import type { ElementRefs } from '@neburyx/contracts';

/** What one input read of the turn is given: the one signal the turn stops on, the charge of a gate read to the turn's and the run's ceilings, and the references earlier registered reads returned. */
export interface InputAccess {
  readonly signal: AbortSignal;
  readonly charge: () => boolean;
  readonly recorded: ElementRefs;
}

export interface AnalysisInstallOptions {
  readonly dispatch: Pick<HostDispatch, 'addTool' | 'signal' | 'admitRead' | 'stopReason'>;
  readonly sourceId: string;
  /** The roles the mapping declares for a source, read when the request is bound; absent, only the tools that need no role are installed. */
  readonly analysisRoles: ((sourceId: string) => AnalysisRoles) | undefined;
  readonly settings: AnalysisSettings;
  readonly policy: AnalysisPolicy;
  /** Reads the turn's input through the gate and builds its projection. */
  readonly readInput: (access: InputAccess) => Promise<AnalysisInputResult>;
  readonly record: ReadRecord;
  readonly coverage: Pick<ReturnType<typeof createCoverageStore>, 'stage'>;
  readonly roles: StarterAnalysisOptions['roles'];
  readonly clock?: () => number;
  readonly runner?: StarterAnalysisOptions['runner'];
  readonly onCollision?: StarterOptions['onCollision'];
}

export interface AnalysisInstall {
  readonly tools: StarterAnalysisTools;
  /** The names of the tools the source's roles allow and the dispatch took. */
  readonly installed: readonly (keyof StarterAnalysisTools)[];
}

const NAMES = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'] as const;

/**
 * Binds the analysis tools to one request's dispatch: the mapping's roles for the bound source decide which of the four are installed, and no other is registered, so a call by name to one that is not installed is the dispatch's own `not-offered` refusal and reads nothing.
 * The tools share the turn's read record and coverage store and stop on the dispatch's one signal; each gate read of an input is admitted by the dispatch. The roles are read here, at each request, so a reloaded mapping changes the next request's offer.
 */
export function installAnalysisTools(options: AnalysisInstallOptions): AnalysisInstall {
  const { dispatch } = options;
  const offer = analysisOffer(options.analysisRoles?.(options.sourceId));
  const tools = starterAnalysisTools({
    settings: options.settings,
    policy: options.policy,
    readInput: () => options.readInput({ signal: dispatch.signal, charge: dispatch.admitRead, recorded: options.record.refs() }),
    stageCoverage: options.coverage.stage,
    roles: options.roles,
    signal: dispatch.signal,
    stopped: dispatch.stopReason,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.runner === undefined ? {} : { runner: options.runner }),
  });
  const installed = NAMES.filter((name) => offer[name] && dispatch.addTool(tools[name], options.onCollision === undefined ? {} : { onCollision: options.onCollision }));
  return { tools, installed };
}
