import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { App } from './app.js';
import { bindBannerToInvestigation } from './banner/bind-investigation.js';
import { createBuiltInBannerController } from './banner/built-in-causes.js';
import { recheckSource } from './access/held-access.js';
import { createApiClient } from './api/client.js';
import { revealsOf } from './api/reveal-requests.js';
import { applyMaskFloor } from './mask/mask-floor.js';
import { appRoutes, createAppShellData } from './routes.js';
import { createClientState } from './state/client-state.js';
import { bindSearchPanel } from './search/search-panel-binder.js';
import { bindFiltersPanel } from './workspace/filters-binder.js';
import { bindGroupPanel } from './workspace/group-binder.js';
import { registerGroupTool } from './workspace/group-tool.js';
import { registerTableTool } from './table/table-tool.js';
import { registerGroupMenuItems } from './workspace/group-menu.js';
import { bindAskPanel } from './ask/ask-binder.js';
import { bindAssistantPanel } from './assistant/assistant-binder.js';
import { bindSummaryPanel } from './summary/summary-binder.js';
import { bindScreeningPanel } from './screening/screening-binder.js';
import { bindPathsActions } from './paths/paths-actions.js';
import { bindPathsPanel } from './paths/paths-binder.js';
import { registerPathsTool } from './paths/paths-tool.js';
import { bindPatternsPanel } from './patterns/patterns-binder.js';
import { registerPatternsTool } from './patterns/patterns-tool.js';
import { registerFiltersTool } from './workspace/filters-tool.js';
import { registerSearchTool } from './search/search-tool.js';
import { createCytoscapeRenderer } from './canvas/cytoscape-renderer.js';
import { registerBuiltInMenuItems } from './workspace/built-in-menu-items.js';
import { withoutReadsWhileSourceChanged } from './api/changed-source-guard.js';
import { registerLookup } from './lookup/register-lookup.js';
import { lookupAccessOf } from './lookup/lookup-access.js';
import { registerBuiltInSlots } from './workspace/built-in-slots.js';
import { registerTable } from './table/register-table.js';
import { registerAiControls } from './ai/register-ai-controls.js';
import { bindAgentRun, browserAgentRunOptions } from './agent-run/agent-binder.js';
import { LeadsBody, LeadsFoot } from './leads/leads-view.js';
import { createCheckedList } from './agent-run/checked-list-view.js';
import { registerExport } from './exports/register-export.js';
import { registerInvestigationMenu } from './lifecycle/register-menu.js';
import { registerBuiltInTools } from './workspace/built-in-tools.js';
import { registerBuiltInKeyBindings } from './workspace/built-in-key-bindings.js';
import { createKeyBindingRegistry } from './workspace/key-binding-registry.js';
import { createMenuRegistry } from './workspace/menu-registry.js';
import { createSelectionActionRegistry } from './workspace/selection-actions.js';
import { bindBuiltInEvidence } from './evidence/built-in.js';
import { bindBuiltInCompare } from './compare/built-in.js';
import { bindBuiltInInspector } from './inspector/built-in-tabs.js';
import { bindLegend } from './workspace/legend-binder.js';
import { bindSupernodePanel } from './workspace/supernode-panel-binder.js';
import { createPanelRegistryFor } from './workspace/panel-registry.js';
import { createSlotRegistry } from './workspace/slots.js';
import { createToolRegistry } from './workspace/tool-registry.js';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-ext-400.css';
import '@fontsource/inter/latin-ext-500.css';
import '@fontsource/inter/latin-ext-600.css';
// Load the symbol faces after the packaged Inter faces so their Unicode ranges take precedence.
import './styles/fonts.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-ext-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-ext-500.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/controls.css';
import './styles/checkbox.css';
import './styles/workspace.css';
import './styles/ai.css';
import './styles/evidence.css';
import './styles/compare.css';
import './styles/sources.css';
import './styles/search.css';
import './styles/filters.css';
import './styles/patterns.css';
import './styles/paths.css';
import './styles/pattern-builder.css';
import './styles/first-run.css';
import './styles/home.css';
import './styles/lifecycle.css';
import './styles/help.css';
import './styles/identity.css';
import './styles/auth.css';
import './styles/invite.css';
import './styles/exports.css';
import './styles/lookup.css';
import './styles/groups.css';
import './styles/views.css';
import './styles/investigations.css';
import './styles/ask.css';
import './styles/agent-run.css';
import './styles/leads.css';
import './styles/assistant.css';
import './styles/new-chat.css';
import './styles/summary.css';
import './styles/screening.css';
import './styles/tour.css';
import './styles/table.css';
import './styles/table-filters.css';
import './styles/table-csv.css';

const root = document.getElementById('root');
if (root === null) throw new Error('the page has no #root element');
const state = createClientState();
const banner = createBuiltInBannerController();
bindBannerToInvestigation(state, banner);
const slots = createSlotRegistry();
registerBuiltInSlots(slots);
const panels = createPanelRegistryFor(state);
bindLegend(state, panels);
bindSearchPanel(state, panels);
bindFiltersPanel(state, panels);
bindGroupPanel(state, panels);
bindSupernodePanel(state, panels);
const { inspector } = bindBuiltInInspector(state, panels);
const tools = createToolRegistry();
registerBuiltInTools(tools);
registerSearchTool(tools, state);
registerFiltersTool(tools, state);
registerGroupTool(tools, state);
registerTableTool(tools, state);
registerPatternsTool(tools, state);
registerPathsTool(tools, state);
const menus = createMenuRegistry();
registerBuiltInMenuItems(menus);
registerGroupMenuItems(menus);
const selectionActions = createSelectionActionRegistry();
const { evidence } = bindBuiltInEvidence(state, panels, inspector, menus);
registerTable(slots, { inspector, evidence }, menus);
bindPatternsPanel(state, panels, evidence);
bindPathsPanel(state, panels, evidence);
bindAskPanel(state, panels);
bindAssistantPanel(state, panels);
bindSummaryPanel(state, panels);
bindScreeningPanel(state, panels);
bindBuiltInCompare(state, panels, menus, selectionActions, evidence);
const keyBindings = createKeyBindingRegistry();
registerBuiltInKeyBindings(keyBindings);
bindPathsActions(state, menus, selectionActions, keyBindings);
// the server writes the tag into the page of a deployment where people sign in
// an answer made under the policy's masking floor puts the screens under it too, whatever /v1/me said before
const client = createApiClient(undefined, { signInRequired: document.querySelector('meta[name="neburyx-identity"]') !== null, onMaskFloor: (sourceId) => applyMaskFloor(state, client, sourceId), onSourceUnavailable: (source) => recheckSource(state, source), reveal: revealsOf(state) });
registerInvestigationMenu(slots, client);
registerExport(slots, client);
registerAiControls(slots);
const agentRun = bindAgentRun(state, panels, slots, client, browserAgentRunOptions());
agentRun.entries.register('leads', LeadsBody, LeadsFoot);
const checkedList = createCheckedList(client);
agentRun.entries.register('checked-list', checkedList.body, checkedList.foot);
const shellData = createAppShellData(client);
const router = createBrowserRouter(appRoutes(client, state, banner, shellData));
registerLookup({ menus, panels, state, navigation: router, client: withoutReadsWhileSourceChanged(client, state), access: lookupAccessOf(shellData) });
createRoot(root).render(
  <StrictMode>
    <App
      router={router}
      state={state}
      banner={banner}
      slots={slots}
      selectionActions={selectionActions}
      tools={tools}
      menus={menus}
      panels={panels}
      keyBindings={keyBindings}
      createRenderer={createCytoscapeRenderer}
    />
  </StrictMode>,
);
