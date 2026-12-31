export const EXPLORE_PATH = '/explore';
/** Where another person's investigation is opened read-only, apart from the address of one's own. */
export const OVERSIGHT_PATH = `${EXPLORE_PATH}/oversight`;
export const oversightPathOf = (investigationId: string): string => `${OVERSIGHT_PATH}/${investigationId}`;
export const ADMIN_PATH = '/admin';
export const ADMIN_SOURCES_PATH = '/admin/sources';
export const ADMIN_AUDIT_PATH = '/admin/audit';
export const ADMIN_USERS_PATH = '/admin/users';
export const ADMIN_BUDGETS_PATH = '/admin/query-budgets';
export const ADMIN_AI_PRIVACY_PATH = '/admin/ai-privacy';
export const SOURCES_PATH = '/sources';
export const INVESTIGATIONS_PATH = '/investigations';
export const PATTERNS_PATH = '/patterns';
export const ASSISTANT_PATH = '/assistant';

export interface NavigationItem {
  readonly to: string;
  readonly label: string;
  readonly icon: string;
  readonly end: boolean;
  readonly alsoCurrentOn?: readonly string[];
  /** False for a page that Explore's rail does not list, as the design draws it. */
  readonly inRail?: false;
}

export const NAVIGATION: readonly NavigationItem[] = [
  { to: '/', label: 'Home', icon: 'icon-home', end: true },
  { to: '/investigations', label: 'Investigations', icon: 'icon-investigations', end: false, alsoCurrentOn: [EXPLORE_PATH] },
  { to: ASSISTANT_PATH, label: 'Assistant', icon: 'icon-assistant', end: false, inRail: false },
  { to: PATTERNS_PATH, label: 'Patterns', icon: 'icon-patterns', end: false, inRail: false },
  { to: SOURCES_PATH, label: 'Sources', icon: 'icon-sources', end: false },
];

/** The workspace of an investigation; with no id, the workspace that belongs to none. */
export const exploreAddressOf = (id: string | null): string => (id === null ? EXPLORE_PATH : `${EXPLORE_PATH}/${id}`);
