import { useMemo, type ReactNode } from 'react';
import { GraphCanvas } from '../canvas/graph-canvas.js';
import { useProfile } from '../canvas/profile-context.js';
import { CanvasRegions } from './canvas-regions.js';
import { ContextMenu } from './context-menu.js';
import { ExpandSelectionAction } from './expand-selection-action.js';
import { HideSelectionAction } from './hide-selection-action.js';
import { ShowOnlySelectionAction } from './show-only-selection-action.js';
import { GroupSelectionAction } from './group-menu.js';
import { GroupGuard } from './group-guard.js';
import { PinSelectionAction } from './pin-selection-action.js';
import { ExpansionStatus } from './expansion-status.js';
import { DockColumn, FloatingPanels } from './panel-host.js';
import { MappedTypesSync } from './mapped-types-sync.js';
import { GraphScope } from './graph-scope.js';
import { HeaderBar } from './header-bar.js';
import { KEY_SCOPE_ATTRIBUTE, useKeyHandler } from './key-binding-handler.js';
import { StartingEntityHint } from './starting-hint.js';
import { NavigationRail } from './navigation-rail.js';
import { StatusBanner } from '../banner/status-banner.js';
import { OversightAnnouncer, OversightBanner } from './oversight-banner.js';
import { NoticeStrip } from './notice-strip.js';
import { useWorkspaceMark } from './workspace-presence.js';
import { SelectionBar } from './selection-bar.js';
import { Slot } from './slots.js';
import { CoverProvider } from '../access/cover.js';
import { heldAccessOf } from '../access/held-record.js';
import { HeldUnavailable } from '../access/held-notice.js';
import { useCovered } from '../access/use-covered.js';
import { useClientState } from '../state/context.js';

export function WorkspaceShell({ canvasView, notice, status, busy = false }: { readonly canvasView?: 'fit' | 'as-drawn'; readonly notice?: ReactNode; readonly status?: ReactNode; readonly busy?: boolean }) {
  const profile = useProfile();
  const state = useClientState();
  const covered = useCovered(state);
  const cover = useMemo(() => (covered ? { retry: heldAccessOf(state).reread } : undefined), [covered, state]);
  useKeyHandler(covered);
  useWorkspaceMark();
  return (
    <CoverProvider value={cover}>
      <div className="workspace" {...{ [KEY_SCOPE_ATTRIBUTE]: 'workspace' }}>
        <NavigationRail />
        <div className="workspace-body">
          <HeaderBar />
          <NoticeStrip extra={notice} />
          <OversightBanner />
          <StatusBanner />
          <OversightAnnouncer />
          {status === undefined ? null : <div className="status-strip">{status}</div>}
          <div className="workspace-stage">
            <div className="canvas-column">
              <main className="canvas-region" aria-busy={busy ? true : undefined}>
                {cover === undefined ? (
                  <>
                    <GraphCanvas profile={profile} view={canvasView} />
                    <MappedTypesSync />
                    <GraphScope />
                    <ExpandSelectionAction />
                    <PinSelectionAction />
                    <HideSelectionAction />
                    <ShowOnlySelectionAction />
                    <GroupSelectionAction />
                    <GroupGuard />
                    <SelectionBar />
                    <StartingEntityHint />
                    <ExpansionStatus />
                    <ContextMenu />
                    <CanvasRegions />
                  </>
                ) : (
                  <HeldUnavailable onRetry={cover.retry} />
                )}
                <FloatingPanels />
              </main>
              {cover === undefined ? <Slot name="table-drawer" /> : null}
            </div>
            <DockColumn />
          </div>
        </div>
      </div>
    </CoverProvider>
  );
}
