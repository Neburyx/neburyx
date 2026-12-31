import { fileURLToPath } from 'node:url';
import { type AiFeature, SUMMARY_DEFAULTS, THREAD_READ_TURNS_DEFAULT, type AskClassifier, type AiTracing, type ConfigureContext, type ConfigureOutcome, type ConfigureWarning, type AskFolder, type CaseSummarizer, type AuditSink, type StoreContext, type ExtensionLogger, type ExtensionRoute, type MountedStores, type ProfileExtension, type RecordQueue } from '@neburyx/contracts';
import { createCheckRunner, type CheckRunner } from '@neburyx-kit/grounded-answers';
import { ANTHROPIC_BASE_URL, createAuditedModelCall, createProductAuditAdapter, createFailureReporter, configureProvider, createTextModel, featureSwitches, productProviderOf, tracingEndpointHost, type AiFeatureSwitches, type AuditedModelCall, type ModelProvider, type ProviderConfiguration } from '@neburyx/ee-ai-runtime';
import { configureAsk, optionalFolderChoice, type AskConfiguration } from './configure.js';
import { createAskClassifier } from './classify/classifier.js';
import { createRefusalRecorder } from './audit-refusal.js';
import { createAskContinueRoute, createAskQuestionRoute } from './questions/question-routes.js';
import { createPgRunStore } from './questions/pg-run-store.js';
import { queuedRunStore } from './questions/queued-run-store.js';
import type { RunStore } from './questions/run-store.js';
import { assistantExamples, type AssistantShown } from './data-examples/assistant.js';
import { askExample, summaryExample } from './data-examples/examples.js';
import { toolStepExamples } from './data-examples/tool-steps.js';
import { queuedSummaryRunStore } from './case-summary/queued-run-store.js';
import { createPgSummaryRunStore, type SummaryRunStore } from './case-summary/run-store.js';
import { queuedAssistantRunStore } from './assistant/queued-run-store.js';
import { createPgAssistantRunStore, type AssistantRunStore } from './assistant/run-store.js';
import { createPgAssistantThreadStore, type AssistantThreadStore } from './assistant/thread-store.js';
import { createPgAssistantPendingStore, type AssistantPendingStore } from './assistant/pending-store.js';
import { createPgSavedListStore, type SavedListStore } from './agent-run/saved-list-store.js';
import { createShowSavedListRoute } from './agent-run/saved-list.js';
import { AGENT_PLAN_DESCRIPTOR } from './agent/plan.js';
import { createAssistantThreadRoute } from './assistant/thread-route.js';
import { ceilingsOf } from './assistant/host-ceilings.js';
import { createScreeningRoute } from './assistant/screening-route.js';
import { createScreeningStore } from './assistant/screening-store.js';
import { createAssistantThreadClearRoute } from './assistant/thread-clear-route.js';
import { createAssistantThreadListRoute } from './assistant/thread-list-route.js';
import { createAssistantThreadLookupRoute } from './assistant/thread-lookup-route.js';
import { createCaseSummarizer } from './case-summary/summarizer.js';
import { summaryProviderConfiguration } from './case-summary/provider-configuration.js';
import { readTokenKeys } from './case-summary/token-keys.js';
import type { TokenKeys } from './case-summary/token-keys.js';
import { createCopyToNotesRoute } from './case-summary/copy-route.js';
import { createReadAiNotesRoute } from './case-summary/notes-read-route.js';
import { createSummaryRoute } from './case-summary/summary-route.js';
import { loadSummaryInstructions } from './case-summary/load-instructions.js';
import type { SummaryInstructions } from './case-summary/instructions.js';
import { readSummarySettings, summaryAvailability, type SummaryAvailability, type SummarySettings } from './case-summary/settings.js';
import { connectionProbes } from './connection-test.js';
import { loadAskFolder } from './folder/load.js';
import type { AssistantInstructions } from './assistant/instructions.js';
import { loadAssistantInstructions } from './assistant/load-instructions.js';
import { readAssistantSettings, rowsAllowed, type AssistantSettings } from './assistant/settings.js';
import { readRunSettings, type RunSettings } from './agent-run/settings.js';
import { configureAgent, openAgentRuntime, type AgentPlanSource, type AgentRuntime, type AgentRuntimeParts, type AgentState, type AgentStoreFactories } from './compose-agent.js';
import { guardAiRouteGroup } from './route-guard.js';
import { assistantProviderConfiguration } from './assistant/provider-configuration.js';
import { createAssistantRouter } from './assistant/router.js';
import { createViewAnswer } from './assistant/view-answer.js';
import { productStarterOffer } from './assistant/starter-production.js';
import { AGENT_PROMPT_ID, AGENT_PROMPT_VERSION, createAgentTurn } from './assistant/agent-turn.js';
import { applyTracingSetting, createAuditedChatModel, readTracingOptIn, tracingNotice } from '@neburyx/ee-assistant-agent';
import { loadViewInstructions, type ViewInstructions } from './assistant/view-instructions.js';
import { loadOverviewInstructions, type OverviewInstructions } from './assistant/overview-instructions.js';
import { OVERVIEW_AUDIT_ACTION, OVERVIEW_PROMPT_ID, OVERVIEW_PROMPT_VERSION } from './assistant/verdict-overview.js';
import { createAssistantTurnRoute } from './assistant/turn-route.js';
import { textBudgetOf } from './assistant/thread-text-context.js';
import { withheldDescriptionWarnings } from './assistant/description-warnings.js';
import { descriptionTexts, folderTexts, hiddenNameWarnings, type SentText } from './hidden-name-warning.js';
import { overPermittedFolder } from './assistant/permitted-folder.js';

/** @public Used by the audited-call integration test of `services/api`, which needs the real audit sink of the application and a real Postgres, so it cannot go through `createEnterpriseExtension()`. */
export { AuditUnavailableError, createAuditedModelCall } from '@neburyx/ee-ai-runtime';
/** @public The type of the context an audited call carries: the audited-call integration test of `services/api` builds one for the real audit sink, as for `createAuditedModelCall` above. */
export type { AuditedCallContext } from '@neburyx/ee-ai-runtime';
/** @public Used by the Neo4j demo-chain test of `services/api`, which checks the citations of the answers of the real application with the product's own check. */
export { citedKeysExist, listedElements } from './summary/index.js';
/** @public Used by the fuzz rig of `services/api`, which mounts the summary route beside the other routes of the application. */
export { createSummaryRoute } from './case-summary/summary-route.js';
/** @public Used by the preview-guard test of `services/api`, which mounts the guard on the real application beside the other route groups. */
export { ROUTE_REFUSED_ACTION, guardAiRouteGroup } from './route-guard.js';
/** @public Test hook: the suites and the `services/api` tests give the extension, the case summarizer and the eval hooks a runner that never offloads a check, so that a loaded machine does not decide where a check runs. */
export { createInlineCheckRunner } from '@neburyx-kit/grounded-answers';
/** @public Used by the completed-route test of `services/api`, which builds the case summarizer of the extension over a stub provider and the real application. */
export { createCaseSummarizer } from './case-summary/summarizer.js';
/** @public Test hooks: the services/api tests build a case summarizer with the in-memory store, and the integration test runs the real store on a Postgres. */
export { createMemorySummaryRunStore, createPgSummaryRunStore } from './case-summary/run-store.js';
/** @public Test hooks, as for the summary: the services/api tests build the assistant with the in-memory store, and the integration test runs the real store on a Postgres. */
export { AssistantRunGuardError, createMemoryAssistantRunStore, createPgAssistantRunStore } from './assistant/run-store.js';
/** @public The entry scripts of the image and of development register it apart from the extension. */
export { openRunRecordRemoval } from './run-record-removal.js';
/** @public Test hooks for the threads of the assistant: the services/api tests run the real store on a Postgres and build the assistant with the in-memory one. */
export { createMemoryAssistantThreadStore, createPgAssistantThreadStore, type AssistantThreadStore } from './assistant/thread-store.js';
/** @public Test hooks for a stored screening: the services/api suite reads one through the real route. */
export { createScreeningRoute, createScreeningStore };
/** @public The lifecycle of an agent run: the module the agent's start route calls, its stores and its limits. */
export { AgentRunStoreError, DecisionNotRecordedError, DEFAULT_RUN_LIMITS, DEFAULT_WAIT_EXPIRY_MS, RUN_RANGES, RUN_VARIABLES, readRunSettings, type RunSettings, RUN_CLOSED_ACTION, RUN_EXPIRED_ACTION, RUN_REFUSED_ACTION, RUN_REMOVAL_FAILED_ACTION, RUN_STARTED_ACTION, RUN_UNCONFIRMED_ACTION, createAgentRuns, createAgentRunStatusRoute, createAgentRunCancelRoute, type AgentRunCancelOptions, createAgentRunStartRoute, RUN_ANSWER_NOT_KEPT_ACTION, type AgentRunStartOptions, createRunRecordReader, type RunRecordAnswer, type RunRecordOptions, type AgentRunStatusOptions, type CurrentBinding, createMemoryAgentRunStore, createPgAgentRunStore, createPgRunAuditReader, runEventsOf, runTraceOf, type RunAuditEvidence, type RunAuditReader, type RunEventsReader, descriptorFault, type AgentRunDeps, type AgentRunStore, type RemovalHook, type PlanDescriptor, type PlanResult, type RunDispatchContext, type RunHandle, type RunLimits, type RunPlan, type ScopeResolution, type StartInput, type StartRequest, type StartResult, type StepAnswer } from './agent-run/index.js';
/** @public Test hook: the services/api suite reads a run's result through the real route and the real stored check. */
export { createAgentRunResultRoute } from './agent-run/index.js';
/** @public Test hooks for the saved checked lists: the services/api integration tests run the real store and the save route on a Postgres. */
export { contentHashOf, createPgSavedListStore, createSaveCheckedListRoute, createShowSavedListRoute, SavedListTakenError, type SavedListStore } from './agent-run/index.js';
/** @public Test hooks for the confirmations that wait for the analyst: the services/api tests and the suites build the assistant with the in-memory store, and the integration test runs the real store on a Postgres. */
export { createMemoryAssistantPendingStore, createPgAssistantPendingStore, type AssistantPendingStore, type MemoryAssistantPendingStore } from './assistant/pending-store.js';
/** @public The instructions of that test. */
export { buildSummaryInstructions } from './case-summary/instructions.js';
/** @public Opens a summary token for the copy to notes and the export that follow, and for the tests of the token. */
export { openToken, sealToken } from './case-summary/token.js';
/** @public The summary section of an export for a token, for the tests of `services/api` that give an export the real renderer with a sealing key of their own. */
export { renderForExport } from './case-summary/export-render.js';
/** @public The routes of the AI notes, for the tests that mount them with a sealing key of their own. */
export { createCopyToNotesRoute } from './case-summary/copy-route.js';
/** @public */
export { createReadAiNotesRoute } from './case-summary/notes-read-route.js';
/** @public The prompt record of a request, which a stub provider of the completed-route test stamps on its answers. */
export { promptRecordOf } from '@neburyx/ee-ai-runtime';
/** @public The types of a stub provider. */
export type { ModelAnswer, ModelProvider } from '@neburyx/ee-ai-runtime';
/** @public The type of a request to the model: the audited-call integration test of `services/api` builds one, and the application of `services/api` is what gives it a real audit sink. */
export type { ModelRequest } from '@neburyx/ee-ai-runtime';

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL('../../migrations', import.meta.url));

/** @public The type `services/api/src/testing/demo-packs.ts` returns from `createEnterpriseExtension()`: without the export its typecheck fails with TS4058, the name cannot be written in the declaration of that exported helper. */
export interface EnterpriseExtension extends ProfileExtension {
  /** The Ask folder read at start-up; undefined before `configure` accepted it. */
  readonly askFolder: () => AskFolder | undefined;
  /** The instructions of a summary call, built at start-up; undefined before `configure` accepted them. */
  readonly summaryInstructions: (sourceId: string) => SummaryInstructions | undefined;
  /** The assistant's settings read at start-up; undefined before `configure` accepted them and while the assistant is off. */
  readonly assistantSettings: () => AssistantSettings | undefined;
  /** The run limits and the wait expiry read at configure, or undefined while the assistant is off or the configuration was refused. */
  readonly agentRunSettings: () => RunSettings | undefined;
  /** The assistant's instructions, with their hash; undefined before `configure` accepted them and while the assistant is off. */
  readonly assistantInstructions: () => AssistantInstructions | undefined;
  /** The summary settings read at start-up; undefined before `configure` accepted them. */
  readonly summarySettings: () => SummarySettings | undefined;
  /** Whether a summary can be drafted now: Ask is configured and the settings, with a size guard, are in. */
  readonly summaryAvailability: () => SummaryAvailability;
  readonly configuration: () => AskConfiguration | undefined;
  /** The classifier of Ask, once the model is configured and the folder is loaded; undefined before. A call is refused at call time when no durable writer is attached. */
  readonly askClassifier: () => AskClassifier | undefined;
  /** The queued audit sink the application attached, or undefined before it was; the audited model call records on the durable writer, not on it. */
  readonly auditSink: () => AuditSink | undefined;
  /** The model behind the audit: defined once the configuration exists; a call is refused at call time when no durable writer is attached, so no route reaches the provider without the audit. */
  readonly model: () => AuditedModelCall | undefined;
  /** The agent as `configure` left it: not composed, unavailable with the reason `not configured`, or configured. */
  readonly agentState: () => AgentState;
  /** The agent's lifecycle and routes, once its stores are open; undefined before and while the agent is not configured. */
  readonly agentRuntime: () => AgentRuntime | undefined;
}

interface EnterpriseExtensionOptions {
  /** Only a test sets this, to a stub on the loopback address; the model client otherwise calls the service. */
  readonly modelBaseUrl?: string;
  /** Only a test sets this: the clock of the summary's time limit. */
  readonly now?: () => number;
  /** Only a test sets this, to a store that opens no connection; the record of the case summary otherwise uses a pool of its own. */
  readonly summaryRunStore?: (context: StoreContext) => SummaryRunStore;
  /** Only a test sets this: the store of the assistant turns' records. */
  readonly assistantRunStore?: (context: StoreContext) => AssistantRunStore;
  /** Only a test sets this: the store of the assistant's threads. */
  readonly assistantThreadStore?: (context: StoreContext) => AssistantThreadStore;
  readonly assistantPendingStore?: (context: StoreContext) => AssistantPendingStore;
  /** Only a test sets this, to a folder that stands in for the summary files shipped with the product. */
  readonly shippedSummaryDirectory?: string;
  /** Only a test sets this, to a folder that stands in for the assistant file shipped with the product. */
  readonly shippedAssistantDirectory?: string;
  /** Only a test sets this, to a store that opens no connection; the run store otherwise writes `ask_runs` on a pool of its own. */
  readonly runStore?: (context: StoreContext) => RunStore & { close(): Promise<void> };
  /** Only a test sets this: the runner of the checks; it otherwise decides by the measured time of a check where it runs. */
  readonly checks?: CheckRunner;
  /** The features that are off; each is on unless named. Only a test sets this until the settings that turn a feature off exist. */
  readonly features?: Partial<AiFeatureSwitches>;
  /** Only a test sets this: the agent's plan, to see an unbuildable or oversized one. */
  readonly agentPlan?: AgentPlanSource;
  /** Only a test sets this: the agent's run store and run audit reader, which otherwise each open a pool of their own. */
  readonly agentStores?: AgentStoreFactories;
  /** Only a test sets this: sees the lifecycle's members as they are composed. */
  readonly onAgentCompose?: AgentRuntimeParts['onCompose'];
  /** Only a test sets this: the saved checked lists' store, in place of the one over the application's database. */
  readonly savedListStore?: (context: StoreContext) => SavedListStore;
}

export function createEnterpriseExtension(options: EnterpriseExtensionOptions = {}): EnterpriseExtension {
  let features = featureSwitches(options.features);
  let tracing: AiTracing = { state: 'off' };
  const checks = options.checks ?? createCheckRunner();
  let configuration: AskConfiguration | undefined;
  let provider: ProviderConfiguration | undefined;
  let environment: Readonly<Record<string, string | undefined>> = {};
  let queuedAudit: AuditSink | undefined;
  let durableAudit: AuditSink | undefined;
  let recordQueue: RecordQueue | undefined;
  const auditOf = (): AuditSink | undefined => queuedAudit;
  /** The sink of every model-call event: the application's durable writer as it is at the moment of the call, never the queue; with none attached the call is refused before the provider is reached. */
  const modelAudit: { readonly sink: AuditSink; readonly ready: () => boolean } = {
    sink: { record: (event, writeOptions) => (durableAudit === undefined ? Promise.reject(new Error('no durable audit writer is attached')) : durableAudit.record(event, writeOptions)) },
    ready: () => durableAudit !== undefined,
  };
  let logger: ExtensionLogger | undefined;
  const refusals = createRefusalRecorder({ durable: () => durableAudit, logger: () => logger });
  let folder: AskFolder | undefined;
  /** The instructions of a summary for a source: the prompt and the typology of the operator's file or else of the source's own Ask folder. */
  let instructions: ((sourceId: string, hiddenNames?: readonly string[]) => SummaryInstructions) | undefined;
  let summarySettings: SummarySettings | undefined;
  let summaryShown: SummaryInstructions | undefined;
  let assistantShown: Omit<AssistantShown, 'multiRead'> | undefined;
  let assistantSettings: AssistantSettings | undefined;
  let agentRunSettings: RunSettings | undefined;
  let sourceBudgets: ConfigureContext['budgets'];
  /** The page that bounds a turn's rows: the one in force now, for a source whose page the extension was told of at start. */
  const pageOf = (sourceId: string, inForce: number | undefined): number | undefined => {
    const configured = sourceBudgets?.[sourceId]?.maxPage;
    return configured === undefined ? undefined : (inForce ?? configured);
  };
  let assistantInstructions: ((hiddenNames?: readonly string[]) => AssistantInstructions) | undefined;
  let viewInstructions: ((sourceId: string, hiddenNames?: readonly string[]) => ViewInstructions) | undefined;
  let overviewInstructions: ((hiddenNames?: readonly string[]) => OverviewInstructions) | undefined;
  let typologyLines: (sourceId: string, hiddenNames?: readonly string[]) => readonly string[] = () => [];
  let tokenKeys: TokenKeys | undefined;
  let summaryRuns: SummaryRunStore | undefined;
  let assistantRuns: AssistantRunStore | undefined;
  let assistantThreads: AssistantThreadStore | undefined;
  let assistantPending: AssistantPendingStore | undefined;
  /** The finished screenings of this process: in memory only, so a restart ends them. */
  const screenings = createScreeningStore(options.now === undefined ? {} : { now: options.now });
  let runs: RunStore | undefined;
  let agentState: AgentState = { status: 'off' };
  /** The extension is loaded for the agent alone: the provider features' routes are not mounted. */
  let agentOnly = false;
  let evidenceOnly = false;
  let agentRuntime: AgentRuntime | undefined;
  /** The read of a saved checked list: mounted once the stores are open, whether or not the agent is available. */
  let savedListRoute: ExtensionRoute | undefined;
  let savedListsOpen: SavedListStore | undefined;
  const reportFailure = createFailureReporter(() => logger);
  /** The text model of the model runtime as the provider the audited call takes. */
  const textProviderOf = (given: Parameters<typeof createTextModel>[0]): ModelProvider => productProviderOf(createTextModel(given));
  const summaryModelOf = (): AuditedModelCall | undefined => {
    if (provider === undefined || summarySettings === undefined) return undefined;
    const own = summaryProviderConfiguration(provider, summarySettings);
    return createAuditedModelCall({ provider: textProviderOf({ configuration: own, env: environment, ...(options.modelBaseUrl === undefined ? {} : { baseUrl: options.modelBaseUrl }) }), configuration: own, ...modelAudit });
  };
  const caseSummarizer = (): CaseSummarizer | undefined =>
    !features.summary || summarySettings === undefined || instructions === undefined ? undefined : createCaseSummarizer({ settings: summarySettings, instructions, checks, onCheckRefused: (reason) => logger?.warn({ event: 'summary.check_refused', reason }, 'a check of a summary reply could not run'), model: summaryModelOf, audit: auditOf, tokenKeys: () => tokenKeys, runs: () => summaryRuns, availability: () => summaryAvailability({ askConfigured: provider !== undefined && instructions !== undefined, settings: summarySettings, tokenKeyConfigured: tokenKeys !== undefined }), ...(options.now === undefined ? {} : { now: options.now }) });
  const askClassifier = (): AskClassifier | undefined => {
    const model = modelOf();
    return !features.ask || model === undefined || configuration === undefined || folder === undefined ? undefined : createAskClassifier({ model, folder: () => folder, retries: { most: configuration.limits.maxRetries, timeoutMs: configuration.limits.timeoutMs } });
  };
  /** Ask's model with no retry inside the provider's client: the classifier makes a failed call again itself, so that the person of the request is looked at before each try. */
  const modelOf = (): AuditedModelCall | undefined => {
    if (configuration === undefined) return undefined;
    const once = { ...configuration, limits: { ...configuration.limits, maxRetries: 0 } };
    return createAuditedModelCall({ provider: textProviderOf({ configuration: once, env: environment, baseUrl: options.modelBaseUrl, onFailure: reportFailure }), configuration: once, ...modelAudit });
  };
  const assistantModelOf = (): AuditedModelCall | undefined => {
    if (provider === undefined || assistantSettings === undefined) return undefined;
    const own = assistantProviderConfiguration(provider, assistantSettings);
    return createAuditedModelCall({ provider: textProviderOf({ configuration: own, env: environment, ...(options.modelBaseUrl === undefined ? {} : { baseUrl: options.modelBaseUrl }) }), configuration: own, ...modelAudit });
  };
  const assistantViewAnswer = (): ReturnType<typeof createViewAnswer> | undefined => {
    const model = assistantModelOf();
    const settings = assistantSettings;
    return !features.assistant || model === undefined || settings === undefined || viewInstructions === undefined ? undefined : createViewAnswer({ model, instructions: (sourceId, hiddenNames) => viewInstructions?.(sourceId, hiddenNames), checks, settings: () => ({ model: settings.model, maxInputTokens: settings.maxInputTokens, maxCalls: settings.maxCalls, timeoutMs: settings.timeoutMs, totalTimeoutMs: settings.totalTimeoutMs }), ...(options.now === undefined ? {} : { now: options.now }) });
  };
  /** The view's own path under the overview's prompt, for what a refusal of a verdict shows beside its fixed sentence. */
  const assistantOverview = (): ReturnType<typeof createViewAnswer> | undefined => {
    const model = assistantModelOf();
    const settings = assistantSettings;
    return !features.assistant || model === undefined || settings === undefined || overviewInstructions === undefined ? undefined : createViewAnswer({ model, prompt: { id: OVERVIEW_PROMPT_ID, version: OVERVIEW_PROMPT_VERSION, action: OVERVIEW_AUDIT_ACTION, connectionsOnly: true }, instructions: (_sourceId, hiddenNames) => overviewInstructions?.(hiddenNames), checks, settings: () => ({ model: settings.model, maxInputTokens: settings.maxInputTokens, maxCalls: settings.maxCalls, timeoutMs: settings.timeoutMs, totalTimeoutMs: settings.totalTimeoutMs }), ...(options.now === undefined ? {} : { now: options.now }) });
  };
  const assistantRouter = (): ReturnType<typeof createAssistantRouter> | undefined => {
    const model = assistantModelOf();
    const settings = assistantSettings;
    return !features.assistant || model === undefined || settings === undefined || assistantInstructions === undefined ? undefined : createAssistantRouter({ model, folder: () => folder, instructions: (hiddenNames) => assistantInstructions?.(hiddenNames), multiRead: () => settings.maxSteps >= 2, maxInputTokens: () => settings.maxInputTokens, maxCalls: () => settings.maxCalls });
  };
  const assistantAgentTurn = (): ReturnType<typeof createAgentTurn> | undefined => {
    const settings = assistantSettings;
    if (!features.assistant || provider === undefined || settings === undefined || viewInstructions === undefined) return undefined;
    const own = assistantProviderConfiguration(provider, settings);
    const adapter = createProductAuditAdapter(modelAudit);
    return createAgentTurn({
      model: (context, trace) => createAuditedChatModel({ configuration: own, env: environment, ...(options.modelBaseUrl === undefined ? {} : { baseUrl: options.modelBaseUrl }), audit: adapter, hook: { context, promptId: AGENT_PROMPT_ID, promptVersion: AGENT_PROMPT_VERSION, modelRef: own.model, ...(trace === undefined ? {} : { trace }) } }),
      modelRef: () => own.model,
      instructions: (sourceId, hiddenNames) => viewInstructions?.(sourceId, hiddenNames),
      settings: (sourceId, page) => {
        const maxPage = pageOf(sourceId, page);
        const rows = maxPage === undefined ? settings.maxRows : rowsAllowed(settings, maxPage);
        return { maxCalls: settings.maxCalls, maxSteps: settings.maxSteps, maxInputTokens: settings.maxInputTokens, timeoutMs: settings.timeoutMs, ...(rows === undefined ? {} : { rowsAllowed: rows }) };
      },
      screening: {
        store: () => screenings,
        settings: (sourceId, page) => {
          const maxPage = pageOf(sourceId, page);
          const rows = maxPage === undefined ? settings.maxRows : rowsAllowed(settings, maxPage);
          return { ceilings: ceilingsOf(settings, rows), comparisons: settings.screeningComparisons, matchCap: settings.screeningMatches };
        },
      },
      checks,
      durable: () => durableAudit,
      starter: productStarterOffer({ settings: () => assistantSettings, durable: () => durableAudit, rowsAllowed: (own, sourceId) => { const maxPage = sourceBudgets?.[sourceId]?.maxPage; return maxPage === undefined ? own.maxRows : rowsAllowed(own, maxPage); } }),
    });
  };
  /** The extension is loaded for the evidence packs alone (no provider feature wants it, the agent is not wanted): it has nothing to serve, so it mounts no route and opens no store (it may be loaded for another extension's sake, such as the evidence packs). */
  const quiet = (): boolean => evidenceOnly;
  const guarded = [
    guardAiRouteGroup({ routes: [createAssistantThreadRoute({ threads: () => assistantThreads, limit: () => assistantSettings?.threadReadTurns ?? THREAD_READ_TURNS_DEFAULT, logger: () => logger, durable: () => durableAudit }), createAssistantThreadClearRoute({ threads: () => assistantThreads, logger: () => logger }), createAssistantThreadListRoute({ threads: () => assistantThreads, logger: () => logger, durable: () => durableAudit }), createAssistantThreadLookupRoute({ threads: () => assistantThreads, logger: () => logger }), createScreeningRoute({ store: () => screenings, durable: () => durableAudit }), overPermittedFolder(() => folder, (permittedFolder) => createAssistantTurnRoute({ screeningVariant: (id) => screenings.variantOf(id), router: assistantRouter, agentTurn: assistantAgentTurn, totalTimeoutMs: () => assistantSettings?.totalTimeoutMs, contextTurns: () => assistantSettings?.contextTurns, contextTextTokens: () => (assistantSettings?.contextText === true ? textBudgetOf(assistantSettings.maxInputTokens) : undefined), typology: (sourceId, hiddenNames) => typologyLines(sourceId, hiddenNames), notesMaxRefs: () => summarySettings?.maxElements ?? SUMMARY_DEFAULTS.maxElements, summaryKeys: () => (features.summary ? tokenKeys : undefined), viewAnswer: assistantViewAnswer, overview: assistantOverview, runs: () => assistantRuns, runSettings: () => assistantSettings, threads: () => assistantThreads, pending: () => assistantPending, records: () => recordQueue, durable: () => durableAudit, refusals, maxMessageWords: () => assistantSettings?.maxMessageWords, folder: permittedFolder, logger: () => logger, ...(options.now === undefined ? {} : { now: options.now }) }))] }, () => features.assistant, 'assistant'),
    guardAiRouteGroup({ routes: [overPermittedFolder(() => folder, (permittedFolder) => createAskQuestionRoute({ folder: permittedFolder, runs: () => runs, logger: () => logger, durable: () => durableAudit, refusals })), overPermittedFolder(() => folder, (permittedFolder) => createAskContinueRoute({ folder: permittedFolder, runs: () => runs, logger: () => logger, durable: () => durableAudit, refusals }))] }, () => features.ask, 'ask'),
    guardAiRouteGroup(
      { routes: [createSummaryRoute({ refusals, tokenKeys: () => tokenKeys }), createCopyToNotesRoute({ tokenKeys: () => tokenKeys, durable: () => durableAudit }), createReadAiNotesRoute({ maxRefs: () => summarySettings?.maxElements ?? SUMMARY_DEFAULTS.maxElements, durable: () => durableAudit })] },
      () => features.summary,
      'summary',
    ),
  ];
  return {
    name: 'ask',
    migrationsDirectory: MIGRATIONS_DIRECTORY,
    attachLogger(attached) {
      logger = attached;
    },
    configuration: () => configuration,
    askFolder: () => folder,
    summaryInstructions: (sourceId) => instructions?.(sourceId),
    summarySettings: () => summarySettings,
    assistantSettings: () => assistantSettings,
    agentRunSettings: () => agentRunSettings,
    assistantInstructions: () => assistantInstructions?.(),
    summaryAvailability: () => summaryAvailability({ askConfigured: configuration !== undefined && instructions !== undefined, settings: summarySettings, tokenKeyConfigured: tokenKeys !== undefined }),
    askClassifier,
    caseSummarizer,
    async configure(_settings, env, context) {
      environment = env;
      // a refused start, or one with the assistant off, leaves tracing off whatever an earlier configuration set
      applyTracingSetting(false);
      tracing = { state: 'off' };
      if (context.features !== undefined) features = featureSwitches(context.features);
      agentOnly = context.agent?.only === true;
      evidenceOnly = context.evidenceOnly === true;
      const agent = configureAgent(env, context, options.agentPlan);
      if (!agent.ok) return { ok: false, problems: agent.problems };
      agentState = agent.state;
      if (agent.state.status === 'not-configured') logger?.warn({ event: 'agent.not_configured', cause: agent.state.cause }, 'the agent cannot be configured here, so it is unavailable');
      const askConfigured = features.ask ? await configureAsk(env) : undefined;
      const providerConfigured = askConfigured ?? (features.summary || features.assistant ? await configureProvider(env) : undefined);
      assistantSettings = undefined;
      agentRunSettings = undefined;
      assistantInstructions = undefined;
      viewInstructions = undefined;
      overviewInstructions = undefined;
      typologyLines = () => [];
      const assistant = features.assistant ? readAssistantSettings(env) : undefined;
      const runSettings = features.assistant ? readRunSettings(env) : undefined;
      const assistantPrompt = features.assistant ? await loadAssistantInstructions({ env, ...(options.shippedAssistantDirectory === undefined ? {} : { shippedDirectory: options.shippedAssistantDirectory }) }) : undefined;
      const viewPrompt = features.assistant ? await loadViewInstructions({ env, ...(options.shippedAssistantDirectory === undefined ? {} : { shippedDirectory: options.shippedAssistantDirectory }) }) : undefined;
      const overviewPrompt = features.assistant ? await loadOverviewInstructions({ env, ...(options.shippedAssistantDirectory === undefined ? {} : { shippedDirectory: options.shippedAssistantDirectory }) }) : undefined;
      const assistantProblems = [...(assistant?.ok === false ? assistant.problems : []), ...(runSettings?.ok === false ? runSettings.problems : []), ...(assistantPrompt?.ok === false ? assistantPrompt.problems : []), ...(viewPrompt?.ok === false ? viewPrompt.problems : []), ...(overviewPrompt?.ok === false ? overviewPrompt.problems : [])];
      if (assistantProblems.length > 0) return { ok: false, problems: assistantProblems };
      const tracingOptIn = features.assistant ? readTracingOptIn(env) : undefined;
      if (tracingOptIn?.ok === false) return { ok: false, problems: [tracingOptIn.problem] };
      if (providerConfigured === undefined) return { ok: true };
      configuration = askConfigured?.configuration;
      provider = providerConfigured.configuration;
      if (!providerConfigured.outcome.ok || provider === undefined) return providerConfigured.outcome;
      const refuse = (problems: readonly string[]): ConfigureOutcome => {
        configuration = undefined;
        provider = undefined;
        return { ok: false, problems };
      };
      let loadedFolder: AskFolder | undefined;
      const warnings: ConfigureWarning[] = [];
      // the assistant's `ask` route reads the folder of intents when there is one; with Ask off the folder is optional
      const folderChoice = askConfigured?.configuration === undefined ? (features.assistant ? optionalFolderChoice(env) : undefined) : { folder: askConfigured.configuration.mappingFolder, problems: [] };
      if (folderChoice !== undefined && folderChoice.problems.length > 0) return refuse(folderChoice.problems);
      if (folderChoice?.folder !== undefined) {
        sourceBudgets = context.budgets;
        const loaded = await loadAskFolder({ folder: folderChoice.folder, sourceIds: context.sourceIds, ...(context.budgets === undefined ? {} : { budgets: context.budgets }) });
        if (loaded.ok) loadedFolder = loaded.folder;
        else if (features.ask) return refuse(loaded.problems);
        else warnings.push({ event: 'assistant.ask_folder_unavailable', message: 'the folder of Ask questions could not be used, so the assistant runs without it' });
      }
      if (features.assistant) warnings.push(...withheldDescriptionWarnings(context.typeDescriptions));
      let readSettings: SummarySettings | undefined;
      let readKeys: TokenKeys | undefined;
      let readInstructions: ((sourceId: string, hiddenNames?: readonly string[]) => SummaryInstructions) | undefined;
      let summaryTexts: readonly (SentText | undefined)[] = [];
      let sendsSourceTypology = false;
      let readShown: SummaryInstructions | undefined;
      if (features.summary) {
        const settings = readSummarySettings(env);
        if (!settings.ok) return refuse(settings.problems);
        const keys = await readTokenKeys(env);
        if (!keys.ok) return refuse(keys.problems);
        const summary = await loadSummaryInstructions({ env, ...(options.shippedSummaryDirectory === undefined ? {} : { shippedDirectory: options.shippedSummaryDirectory }) });
        if (!summary.ok) return refuse(summary.problems);
        readSettings = settings.settings;
        readKeys = keys.keys;
        summaryTexts = [summary.operatorText, summary.operatorTypology];
        readShown = summary.exampleFor(loadedFolder?.sourceIds.some((id) => loadedFolder?.source(id)?.typology !== undefined) === true);
        sendsSourceTypology = summary.operatorTypology === undefined;
        readInstructions = (sourceId, hiddenNames) => summary.instructionsFor(loadedFolder?.source(sourceId)?.typology?.text ?? '', hiddenNames);
      }
      assistantSettings = assistant?.ok === true ? assistant.settings : undefined;
      agentRunSettings = runSettings?.ok === true ? runSettings.settings : undefined;
      assistantInstructions = assistantPrompt?.ok === true ? assistantPrompt.instructionsFor : undefined;
      viewInstructions = viewPrompt?.ok === true ? (sourceId, hiddenNames) => viewPrompt.instructionsFor(loadedFolder?.source(sourceId)?.typology?.text ?? '', hiddenNames) : undefined;
      overviewInstructions = overviewPrompt?.ok === true ? overviewPrompt.instructionsFor : undefined;
      typologyLines = viewPrompt?.ok === true ? (sourceId, hiddenNames) => viewPrompt.typologyFor(loadedFolder?.source(sourceId)?.typology?.text ?? '', hiddenNames) : () => [];
      folder = loadedFolder;
      instructions = readInstructions;
      summarySettings = readSettings;
      summaryShown = readShown;
      const folderHasTypology = loadedFolder?.sourceIds.some((id) => loadedFolder?.source(id)?.typology !== undefined) === true;
      assistantShown =
        assistantPrompt?.ok === true && viewPrompt?.ok === true && overviewPrompt?.ok === true
          ? {
              routerPrompt: assistantPrompt.shownPrompt,
              hasQuestions: loadedFolder !== undefined,
              hasDescriptions: Object.values(context.typeDescriptions ?? {}).some((types) => [...types.entityTypes, ...types.relationshipTypes].some((type) => type.description !== undefined)),
              view: viewPrompt.exampleFor(folderHasTypology),
              overview: overviewPrompt.example,
            }
          : undefined;
      tokenKeys = readKeys;
      const assistantTexts = [assistantPrompt, viewPrompt].map((prompt) => (prompt?.ok === true ? prompt.operatorText : undefined));
      const viewTypology = viewPrompt?.ok === true ? viewPrompt.operatorTypology : undefined;
      const promptTexts = [...summaryTexts, ...assistantTexts, viewTypology, overviewPrompt?.ok === true ? overviewPrompt.operatorText : undefined].filter((text) => text !== undefined);
      sendsSourceTypology ||= features.assistant && viewTypology === undefined;
      const sent = [...folderTexts(loadedFolder, { intents: features.assistant, typology: sendsSourceTypology }), ...(features.assistant ? descriptionTexts(context.typeDescriptions) : []), ...promptTexts];
      warnings.push(...hiddenNameWarnings(context.hiddenTypesByRole, sent));
      const traced = tracingOptIn === undefined ? undefined : applyTracingSetting(tracingOptIn.optIn);
      if (traced !== undefined) tracing = traced.state === 'on' ? { state: 'on', host: tracingEndpointHost() } : { state: traced.state };
      const tracingNote = traced === undefined ? undefined : tracingNotice(traced);
      if (tracingNote !== undefined) warnings.push({ event: 'assistant.tracing_variables', message: tracingNote });
      return warnings.length === 0 ? providerConfigured.outcome : { ok: true, warnings };
    },
    auditSink: auditOf,
    attachAudit(sink) {
      queuedAudit = sink;
    },
    attachDurableAudit(writer) {
      durableAudit = writer;
    },
    attachRecordQueue(queue) {
      recordQueue = queue;
    },
    model: modelOf,
    agentState: () => agentState,
    agentRuntime: () => agentRuntime,
    hasSavedCheckedList: async (investigationId) => savedListsOpen?.hasShown(investigationId),
    aiDataFacts: () => ({
      provider: { name: 'anthropic', host: new URL(options.modelBaseUrl ?? ANTHROPIC_BASE_URL).host },
      models: {
        ...(configuration === undefined ? {} : { ask: configuration.model }),
        ...(provider === undefined || summarySettings === undefined ? {} : { summary: summarySettings.model }),
        ...(provider === undefined || assistantSettings === undefined ? {} : { assistant: assistantSettings.model }),
      },
      ...(features.assistant ? { tracing } : {}),
      ...(provider === undefined || assistantSettings === undefined ? {} : { assistantContext: { text: assistantSettings.contextText, turns: assistantSettings.contextTurns } }),
      keptDays: {
        ...(provider === undefined || summarySettings === undefined ? {} : { summary: summarySettings.retentionDays }),
        ...(provider === undefined || assistantSettings === undefined ? {} : { assistant: assistantSettings.runRetentionDays }),
      },
      examples: [...(configuration === undefined ? [] : [askExample()]), ...(provider === undefined || summaryShown === undefined ? [] : [summaryExample(summaryShown)]), ...(provider === undefined || assistantSettings === undefined || assistantShown === undefined ? [] : [...assistantExamples({ ...assistantShown, multiRead: assistantSettings.maxSteps >= 2 }), ...toolStepExamples(assistantShown)])],
    }),
    aiConnectionProbes: (asked) => {
      const own: Record<AiFeature, ProviderConfiguration | undefined> = {
        ask: configuration,
        summary: provider === undefined || summarySettings === undefined ? undefined : summaryProviderConfiguration(provider, summarySettings),
        assistant: provider === undefined || assistantSettings === undefined ? undefined : assistantProviderConfiguration(provider, assistantSettings),
      };
      const configurations = asked.flatMap((feature) => (own[feature] === undefined ? [] : [[feature, own[feature]] as const]));
      return connectionProbes({ configurations, env: environment, ...(options.modelBaseUrl === undefined ? {} : { baseUrl: options.modelBaseUrl }), onFailure: reportFailure });
    },
    aiAvailability: () => ({
      ask: { available: features.ask && askClassifier() !== undefined },
      summary: { available: features.summary && caseSummarizer()?.availability().available === true },
      assistant: assistantRouter() !== undefined && assistantSettings !== undefined ? { available: true, messageWords: assistantSettings.maxMessageWords, model: assistantSettings.model } : { available: false },
      // the extension loaded with the agent not asked for: its switch is off; one that cannot be configured, or whose stores are not open, is not configured
      agent: agentState.status === 'off' ? { available: false, reason: 'switched off' } : agentRuntime !== undefined ? { available: true } : { available: false, reason: 'not configured' },
    }),
    openStores(context) {
      if (quiet()) return { close: () => Promise.resolve(), stopRuns: () => Promise.resolve() };
      const store = features.ask ? (options.runStore ?? createPgRunStore)(context) : undefined;
      runs = store === undefined ? undefined : queuedRunStore(store, () => recordQueue);
      const summaryStore = features.summary ? (options.summaryRunStore ?? createPgSummaryRunStore)(context) : undefined;
      summaryRuns = summaryStore === undefined ? undefined : queuedSummaryRunStore(summaryStore, () => recordQueue);
      const assistantStore = features.assistant ? (options.assistantRunStore ?? createPgAssistantRunStore)(context) : undefined;
      assistantRuns = assistantStore === undefined ? undefined : queuedAssistantRunStore(assistantStore, () => recordQueue);
      assistantThreads = features.assistant ? (options.assistantThreadStore ?? createPgAssistantThreadStore)(context) : undefined;
      assistantPending = features.assistant ? (options.assistantPendingStore ?? createPgAssistantPendingStore)(context) : undefined;
      // saved lists stay readable wherever the extension loads, the agent on or off
      const savedLists = (options.savedListStore ?? createPgSavedListStore)(context);
      savedListsOpen = savedLists;
      savedListRoute = createShowSavedListRoute({ lists: savedLists, durable: () => durableAudit, planVersion: () => (agentState.status === 'configured' ? agentState.configuration.descriptor.version : AGENT_PLAN_DESCRIPTOR.version) });
      agentRuntime =
        agentState.status === 'configured'
          ? openAgentRuntime({ configuration: agentState.configuration, context, savedLists, durable: () => durableAudit, queued: () => queuedAudit, logger: () => logger, ...(options.agentStores === undefined ? {} : { stores: options.agentStores }), ...(options.now === undefined ? {} : { now: options.now }), ...(options.onAgentCompose === undefined ? {} : { onCompose: options.onAgentCompose }) })
          : undefined;
      const openedAgent = agentRuntime;
      // one close ends every pool, and a failure to end one does not leave the others open
      let closing: Promise<void> | undefined;
      return {
        stopRuns: async () => {
          await openedAgent?.stop();
        },
        close: () =>
          (closing ??= Promise.allSettled([store?.close(), summaryStore?.close(), assistantStore?.close(), assistantThreads?.close(), assistantPending?.close(), openedAgent?.stop(), savedLists.close()]).then((results) => {
            const failed = results.find((result) => result.status === 'rejected');
            if (failed?.status === 'rejected') throw failed.reason;
          })),
      };
    },
    // read when the application mounts the routes, after `configure` and `openStores`: an agent-only load mounts no route of the provider features, and the agent's routes only once its stores are open
    get routeGroups() {
      if (quiet()) return [];
      return [{ routes: [...(agentOnly ? [] : guarded.flatMap((group) => group.routes)), ...(agentRuntime?.routes ?? []), ...(savedListRoute === undefined ? [] : [savedListRoute])] }];
    },
  };
}
