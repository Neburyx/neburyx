/** The browser projects: every spec runs at 1440 wide, and the specs below also (or only) at 1280. */
export const WIDE = 'laptop-1440';
export const NARROW = 'laptop-1280';
export const BENCHMARK = 'benchmark';
/** The check of a running image of the product, in its own folder; it exists only when the image's address is given. */
export const AGENT_IMAGE = 'agent-image';

/** Specs whose result depends on the width of the window (a region inside the window, boxes that must not overlap): they run at both widths. */
export const WIDTH_DEPENDENT: readonly string[] = [
  'access-changed.spec.ts',
  'admin-audit.spec.ts',
  'admin-retention.spec.ts',
  'ai-connection-test.spec.ts',
  'console-invites.spec.ts',
  'console-overview.spec.ts',
  'console-role.spec.ts',
  'console-transfer.spec.ts',
  'console-teams.spec.ts',
  'query-budgets.spec.ts',
  'source-gone.spec.ts',
  'source-rules-mismatch.spec.ts',
  'agent-run.spec.ts',
  'ai-header.spec.ts',
  'ai-viewer.spec.ts',
  'ask-panel.spec.ts',
  'assistant-clear.spec.ts',
  'assistant-page.spec.ts',
  'assistant-popout.spec.ts',
  'assistant-panel.spec.ts',
  'assistant-selection-windows.spec.ts',
  'assistant-wide.spec.ts',
  'chat-list.spec.ts',
  'closed-pill.spec.ts',
  'new-chat.spec.ts',
  'compare.spec.ts',
  'evidence-packs-tab.spec.ts',
  'viewer-workspace.spec.ts',
  'viewer-patterns.spec.ts',
  'export-pack.spec.ts',
  'evidence.spec.ts',
  'expand-filters.spec.ts',
  'expand-window.spec.ts',
  'first-open-zoom.spec.ts',
  'first-run.spec.ts',
  'header-fit.spec.ts',
  'help-menu.spec.ts',
  'home-controls.spec.ts',
  'hung-reads.spec.ts',
  'identity-break-glass.spec.ts',
  'identity-menu.spec.ts',
  'identity-session-ended.spec.ts',
  'identity-sign-in.spec.ts',
  'identity-signed-link.spec.ts',
  'identity-sso.spec.ts',
  'identity-invite.spec.ts',
  'identity-password.spec.ts',
  'identity-recovery.spec.ts',
  'identity-investigations.spec.ts',
  'identity-oversight.spec.ts',
  'inspector.spec.ts',
  'layouts.spec.ts',
  'page-shell.spec.ts',
  'panel-headings.spec.ts',
  'panel-layout.spec.ts',
  'panel-placement.spec.ts',
  'open-panels-changed-source.spec.ts',
  'path-panel-combinations.spec.ts',
  'paths.spec.ts',
  'pattern-builder.spec.ts',
  'pattern-run.spec.ts',
  'pattern-run-long.spec.ts',
  'patterns-keyboard.spec.ts',
  'patterns-library.spec.ts',
  'patterns-panel.spec.ts',
  'policy-lock.spec.ts',
  'saved-list.spec.ts',
  'saved-patterns.spec.ts',
  'starting-hint.spec.ts',
  'summary-panel.spec.ts',
  'supernode-panel.spec.ts',
  'table-row-actions.spec.ts',
  'table.spec.ts',
  'table-one-set.spec.ts',
  'table-requests.spec.ts',
  'table-export-agreement.spec.ts',
  'table-keyboard.spec.ts',
  'table-combinations.spec.ts',
  'table-mask.spec.ts',
  'table-readouts.spec.ts',
  'table-states.spec.ts',
  'tour.spec.ts',
  'workspace-shell.spec.ts',
  'zoom-beside-panels.spec.ts',
  'zoomed-out.spec.ts',
];

/** Specs made for the narrow window: each skips at any other width. */
export const ONLY_1280: readonly string[] = ['left-panel.spec.ts', 'short-canvas.spec.ts'];

/** Specs that carry a width marker and are in neither list, each with the reason one width (or their own sizes) is enough. */
export const EXEMPT: Readonly<Record<string, string>> = {
  'benchmark.spec.ts': 'runs in the benchmark project, at its own size',
  'held-gate.spec.ts': 'sets 1440 × 900 and 1280 × 720 itself for its captures, and asserts words and states, not boxes',
  'deletion.spec.ts': 'sets 1280 and 1440 itself in one test',
  'draft-reload.spec.ts': 'drags from offsets of the canvas box, so the result does not depend on the width',
  'evidence-selection.spec.ts': 'clicks near the edge of the canvas box, relative to the box',
  'scope-strip.spec.ts': 'measures offsets from the canvas region, so the result does not depend on the width',
  'keyboard-canvas.spec.ts': 'right-clicks at an offset from the corner of the canvas box',
  'modifier-click.spec.ts': 'clicks at an offset from the corner of the canvas box',
  'derived-evidence.spec.ts': 'sets 1440 x 900 and 1280 x 720 itself',
  'focus-neighborhood.spec.ts': 'sets its own widths',
  'named-views.spec.ts': 'compares the vertical order of stacked blocks, which does not change with the width',
  'pin-position.spec.ts': 'turns a model position into a screen position from the canvas box, pan and zoom, so it is relative to the canvas',
  'search-filters.spec.ts': 'sets its own 640 px width',
  'search-tool.spec.ts': 'brings an entity to the middle of the canvas box, relative to the box',
  'search.spec.ts': 'reads the project name only to make a search text unique',
  'table-columns.spec.ts': 'sets 1440 x 900 and its 1280 windows itself, and measures the menu from the window, the inspector and the drawer it stands in',
  'table-drill.spec.ts': 'sets 1440 and 1280 (beside the comparison too) itself for the bar, and measures the rest from the canvas and the drawer',
  'table-filters.spec.ts': 'sets 1440 and its 912 drawer under 1100 px itself',
  'table-selection.spec.ts': 'sets 1440 and 1280 (beside the comparison too) itself for the rows and the note, and measures the pans from the canvas and its covers',
  'table-csv.spec.ts': 'sets 1440 × 900, 1440 × 760 and 1280 × 720 itself for the measured boxes and the keyboard path; the copy and the export compare text, not boxes',
  'sources-controls.spec.ts': 'asserts a button is narrower than 200 px and not as wide as its section, which the wider window tests more strictly',
};

const isBenchmark = (file: string): boolean => file.includes('benchmark');

/** The projects a spec runs in. */
export function projectsOf(file: string): readonly string[] {
  if (isBenchmark(file)) return [BENCHMARK];
  if (ONLY_1280.includes(file)) return [NARROW];
  return WIDTH_DEPENDENT.includes(file) ? [WIDE, NARROW] : [WIDE];
}

/** A pattern that matches one spec file by its name. */
export const patternOf = (file: string): RegExp => new RegExp(`(^|/)${file.replace(/\./g, '\\.')}$`);

/** What a spec has to carry to be a candidate for a second width, searched for in its text. */
export const WIDTH_MARKERS: readonly RegExp[] = [
  /viewportSize/,
  /viewport\?\.width/,
  /test\.use\(\{[^}]*viewport/,
  /setViewportSize/,
  /expectInsideViewport/,
  /boxOf\(/,
  /boundingBox\(/,
  /(testInfo|info)\.project/,
  /\b(1280|1440)\b/,
];
