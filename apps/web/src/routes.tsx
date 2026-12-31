import { DEEP_LINK_ROUTE } from './investigations/deep-link.js';
import { nodeTitleOf } from './access/use-covered.js';
import { purgeOnMaskChange, purgeWhenUnsavedLeft } from './api/purge-on-mask-change.js';
import { Link, Outlet, type RouteObject } from 'react-router';
import type { ApiClient } from './api/client.js';
import { ProfileProvider } from './canvas/profile-context.js';
import { createProfileStore } from './canvas/profile-store.js';
import { PageHeading } from './shell/page-heading.js';
import { ADMIN_BUDGETS_PATH, ADMIN_AUDIT_PATH, ADMIN_SOURCES_PATH, ADMIN_USERS_PATH, ADMIN_PATH, ADMIN_AI_PRIVACY_PATH, ASSISTANT_PATH, EXPLORE_PATH, OVERSIGHT_PATH } from './shell/navigation.js';
import { AdminAudit } from './admin/admin-audit.js';
import { AdminSources } from './admin/admin-sources.js';
import { AdminUsers } from './admin/admin-users.js';
import { AdminBudgets } from './admin/admin-budgets.js';
import { AiPrivacy } from './admin/ai-privacy.js';
import { Overview } from './admin/overview.js';
import { NotFound } from './shell/not-found.js';
import { OversightInvestigation } from './investigations/oversight-investigation.js';
import { PageShell } from './shell/page-shell.js';
import { SessionWatch } from './session/session-watch.js';
import { InvitePage } from './invite/invite-page.js';
import { RecoveryPage } from './recovery/recovery-page.js';
import { SignInGate } from './sign-in/sign-in-gate.js';
import { SearchPage } from './search/search-page.js';
import { ApiClientProvider } from './api/client-context.js';
import { createWorkspacePresence, WorkspacePresenceProvider } from './workspace/workspace-presence.js';
import { SearchShortcut } from './search/search-shortcut.js';
import { LibraryPage } from './patterns/library/library-page.js';
import { SourcesPage } from './sources/sources-page.js';
import { createExcerpts } from './sources/excerpts.js';
import { ExcerptsProvider } from './sources/excerpts-context.js';
import { createTestRuns } from './sources/test-runs.js';
import { TestRunsProvider } from './sources/test-runs-context.js';
import { bindMaskFloor } from './mask/mask-floor.js';
import { bindHeldAccess, onTagsChanged } from './access/held-access.js';
import { bindLostSources } from './investigations/lost-sources.js';
import { answeredData, createShellData, ShellDataProvider, type ShellDataStore } from './shell/shell-data.js';
import { createCoverageStore } from './api/coverage-store.js';
import { createDerivedStore } from './api/derived-store.js';
import { withoutReadsWhileSourceChanged } from './api/changed-source-guard.js';
import { withoutUnmappedReads } from './api/unmapped-guard.js';
import { createPreviewStore } from './api/preview-store.js';
import { CoverageProvider } from './workspace/coverage-context.js';
import { createEdgeReadStore, dropReadsOnNewEpoch, EdgeReadProvider } from './evidence/edge-read.js';
import { createEntityReadStore, EntityReadProvider } from './inspector/entity-read.js';
import { DerivedProvider } from './workspace/derived-context.js';
import { PreviewProvider } from './workspace/preview-context.js';
import { PathsProvider } from './paths/paths-context.js';
import { ExpandProvider } from './workspace/expand-context.js';
import { createHeavyGuard } from './api/heavy-guard.js';
import { createExpandStore } from './api/expand-store.js';
import { LeaveGuard } from './draft/draft-status.js';
import type { ClientState } from './state/client-state.js';
import type { BannerController } from './banner/banner-controller.js';
import { bannerReporter } from './banner/banner-reporter.js';
import { createRequestTracker } from './banner/request-tracker.js';
import { sourceNameOf } from './shell/current-source.js';
import { StartPage } from './first-run/start-page.js';
import { RecentProvider } from './home/recent-context.js';
import { InvestigationsPage } from './investigations-page/investigations-page.js';
import { createRecentInvestigations } from './home/recent-store.js';
import { DeepLinkPage } from './investigations/deep-link-page.js';
import { ExploreInvestigation } from './investigations/explore-investigation.js';
import { AssistantEntry, AssistantPage } from './assistant/assistant-page.js';
import { BareExplore } from './workspace/bare-explore.js';
import { ShortcutSheet } from './workspace/shortcut-sheet.js';
import { TourHost } from './tour/tour-host.js';
import { workspaceOf } from './state/investigation-state.js';

function developmentRoutes(client: ApiClient): RouteObject[] {
  if (!__DEV_TOOLS__) return [];
  return [
    {
      path: 'dev/fixture',
      lazy: async () => {
        const { FixturePage } = await import('./dev/fixture-page.js');
        return { element: <FixturePage client={client} /> };
      },
    },
    {
      path: 'dev/open-link',
      lazy: async () => {
        const { OpenLinkPage } = await import('./dev/open-link-page.js');
        return { element: <OpenLinkPage /> };
      },
    },
    {
      path: 'dev/open-entity',
      lazy: async () => {
        const { OpenEntityPage } = await import('./dev/open-entity-page.js');
        return { element: <OpenEntityPage client={client} /> };
      },
    },
  ];
}

function workspaceDevelopmentRoutes(): RouteObject[] {
  if (!__DEV_TOOLS__) return [];
  return [
    {
      path: 'dev/frame-sample',
      lazy: async () => {
        const { FrameSamplePage } = await import('./dev/frame-sample-page.js');
        return { element: <FrameSamplePage /> };
      },
    },
  ];
}

// whoever opens an invite or recovery link has no session, so a page opened on one reads nothing of the application
export function createAppShellData(client: ApiClient): ShellDataStore {
  return createShellData(client, { whenProvided: typeof window !== 'undefined' && /^\/(invite|recover)\/?$/i.test(window.location.pathname) });
}

export function appRoutes(client: ApiClient, state: ClientState, banner?: BannerController, shellData: ShellDataStore = createAppShellData(client)): RouteObject[] {
  const testRuns = createTestRuns(client, shellData);
  const excerpts = createExcerpts(client);
  const profile = createProfileStore(client, state.investigation);
  const person = (): string => answeredData(shellData.getState().me)?.principal.id ?? '';
  const report = banner === undefined ? undefined : bannerReporter(banner, (sourceId) => sourceNameOf(answeredData(shellData.getState().sources)?.items ?? [], sourceId));
  const sourceItems = () => answeredData(shellData.getState().sources)?.items ?? [];
  const workspace = (): string => String(workspaceOf(state.investigation.getState()));
  const tracker =
    banner === undefined
      ? undefined
      : createRequestTracker(banner, {
          titleOf: (ref) => nodeTitleOf(state, ref),
          timeoutOf: (sourceId) => sourceItems().find((source) => source.id === sourceId)?.timeoutMs,
          workspace,
        });
  const reads = withoutReadsWhileSourceChanged(withoutUnmappedReads(client, state), state);
  const previews = createPreviewStore(reads, person, report, tracker, workspace);
  const derived = createDerivedStore(reads, state, person, workspace);
  const entityReads = createEntityReadStore(reads, person, workspace);
  const edgeReads = createEdgeReadStore(reads, person, workspace);
  dropReadsOnNewEpoch(state, edgeReads);
  purgeWhenUnsavedLeft(state, [derived, entityReads]);
  const coverage = createCoverageStore(reads, person, report);
  purgeOnMaskChange(state, [previews, derived, entityReads, coverage]);
  // a banner tells of the view on screen, so only a change of what that view is read with takes it down
  state.mask.subscribe(() => banner?.clear());
  bindMaskFloor(state, client, shellData);
  const expansions = createExpandStore(reads, state, person, report, banner === undefined ? undefined : createHeavyGuard(previews, banner, state), tracker);
  const recent = createRecentInvestigations(client);
  bindHeldAccess(state, shellData);
  // the recent entries carry titles read from their sources: a change of what one allows drops them and asks again
  onTagsChanged(state, () => recent.clear());
  bindLostSources(state, client, shellData, () => {
    for (const store of [previews, derived, entityReads, edgeReads, coverage]) store.clear();
    recent.clear();
  });
  const presence = createWorkspacePresence();
  return [
    // outside the application: the person has no session, and each page asks for nothing but its own two things
    {
      path: '/invite',
      element: (
        <ApiClientProvider client={client}>
          <InvitePage />
        </ApiClientProvider>
      ),
    },
    {
      path: '/recover',
      element: (
        <ApiClientProvider client={client}>
          <RecoveryPage />
        </ApiClientProvider>
      ),
    },
    {
      path: '/',
      element: (
        <ApiClientProvider client={client}>
          <WorkspacePresenceProvider presence={presence}>
            <ShellDataProvider store={shellData}>
              <ProfileProvider store={profile}>
                <PreviewProvider store={previews}>
                <DerivedProvider store={derived}>
                <EntityReadProvider store={entityReads}>
                <EdgeReadProvider store={edgeReads}>
                <CoverageProvider store={coverage}>
                <ExpandProvider store={expansions}>
                <PathsProvider environment={{ ...(report === undefined ? {} : { report }), ...(tracker === undefined ? {} : { tracker }) }}>
                <TestRunsProvider runs={testRuns}>
                  <ExcerptsProvider excerpts={excerpts}>
                    <SignInGate>
                      <SearchShortcut />
                      <ShortcutSheet />
                      <TourHost />
                      <LeaveGuard />
                      <SessionWatch />
                      <RecentProvider recent={recent}>
                        <Outlet />
                      </RecentProvider>
                    </SignInGate>
                  </ExcerptsProvider>
                </TestRunsProvider>
                </PathsProvider>
                </ExpandProvider>
                </CoverageProvider>
                </EdgeReadProvider>
                </EntityReadProvider>
                </DerivedProvider>
                </PreviewProvider>
              </ProfileProvider>
            </ShellDataProvider>
          </WorkspacePresenceProvider>
        </ApiClientProvider>
      ),
      children: [
        {
          element: <PageShell />,
          children: [
            { index: true, element: <StartPage /> },
            { path: 'investigations', element: <InvestigationsPage /> },
            { path: 'search', element: <SearchPage client={client} /> },
            { path: 'patterns', element: <LibraryPage /> },
            { path: 'sources', element: <SourcesPage /> },
            { path: ADMIN_PATH, element: <Overview /> },
            { path: ADMIN_SOURCES_PATH, element: <AdminSources /> },
            { path: ADMIN_USERS_PATH, element: <AdminUsers /> },
            { path: ADMIN_AUDIT_PATH, element: <AdminAudit /> },
            { path: ADMIN_BUDGETS_PATH, element: <AdminBudgets /> },
            { path: ADMIN_AI_PRIVACY_PATH, element: <AiPrivacy /> },
            ...developmentRoutes(client),
            { path: '*', element: <NotFound /> },
          ],
        },
        // outside the shell: a link that may not be opened takes the whole window, so the page puts its own frame around everything else
        { path: DEEP_LINK_ROUTE, element: <DeepLinkPage client={client} /> },
        { path: ASSISTANT_PATH, element: <AssistantEntry /> },
        { path: `${ASSISTANT_PATH}/:investigationId`, element: <AssistantPage client={client} /> },
        { path: EXPLORE_PATH, element: <BareExplore /> },
        { path: `${EXPLORE_PATH}/:investigationId`, element: <ExploreInvestigation client={client} /> },
        { path: `${OVERSIGHT_PATH}/:investigationId`, element: <OversightInvestigation client={client} /> },
        ...workspaceDevelopmentRoutes(),
      ],
    },
  ];
}
