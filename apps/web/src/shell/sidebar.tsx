import { Link, NavLink, useMatch } from 'react-router';
import { HELP_ITEMS } from '../help/help-items.js';
import { HelpMenu } from '../help/help-menu.js';
import { BrandMark } from './brand-mark.js';
import { IdentityBlock } from './identity-block.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector, type ReadableStore } from '../state/store.js';
import { ADMIN_AI_PRIVACY_PATH, ADMIN_BUDGETS_PATH, ADMIN_AUDIT_PATH, ADMIN_PATH, ADMIN_SOURCES_PATH, ADMIN_USERS_PATH, ASSISTANT_PATH, NAVIGATION, SOURCES_PATH, type NavigationItem } from './navigation.js';
import { useAdministrationWhenProvided } from './shell-data.js';
import { SourceLine } from './source-line.js';

const NO_INVESTIGATION: ReadableStore<null> = { getState: () => null, subscribe: () => () => undefined };

/** Where the Assistant entry goes: the investigation held in this window, else the page that says to open one. */
function useAssistantTarget(): string {
  const state = useClientStateWhenProvided();
  const held = useStoreSelector<{ readonly id: string | null } | null, string | null>(state?.investigation ?? NO_INVESTIGATION, (investigation) => investigation?.id ?? null);
  return held === null ? ASSISTANT_PATH : `${ASSISTANT_PATH}/${encodeURIComponent(held)}`;
}

function Links({ items, section, assistantTarget }: { readonly items: readonly NavigationItem[]; readonly section?: string | undefined; readonly assistantTarget: string }) {
  return (
    <ul>
      {items.map((item) => (
        <li key={item.to}>
          {item.to === section ? (
            <Link to={item.to} aria-current="location">
              <span className={`icon ${item.icon}`} aria-hidden="true" />
              {item.label}
            </Link>
          ) : (
            <NavLink to={item.to === ASSISTANT_PATH ? assistantTarget : item.to} end={item.end}>
              <span className={`icon ${item.icon}`} aria-hidden="true" />
              {item.label}
            </NavLink>
          )}
        </li>
      ))}
    </ul>
  );
}

const WORK = NAVIGATION.filter((item) => item.to !== SOURCES_PATH);
const ADMINISTRATION: readonly NavigationItem[] = [{ to: ADMIN_PATH, label: 'Overview', icon: 'icon-overview', end: true }, { to: ADMIN_USERS_PATH, label: 'Users and access', icon: 'icon-users', end: true }, { to: ADMIN_SOURCES_PATH, label: 'Sources', icon: 'icon-sources', end: true }, { to: ADMIN_BUDGETS_PATH, label: 'Query budgets', icon: 'icon-budgets', end: true }, { to: ADMIN_AUDIT_PATH, label: 'Audit log', icon: 'icon-audit', end: true }, { to: ADMIN_AI_PRIVACY_PATH, label: 'AI and privacy', icon: 'icon-assistant', end: true }];

/** `section` names the entry a page belongs to when its own address does not say so. */
export function Sidebar({ section }: { readonly section?: string | undefined }) {
  const assistantTarget = useAssistantTarget();
  const administrator = useAdministrationWhenProvided();
  const onOverview = useMatch(ADMIN_PATH) !== null;
  const onAdminSources = useMatch(ADMIN_SOURCES_PATH) !== null;
  const onAdminAudit = useMatch(ADMIN_AUDIT_PATH) !== null;
  const onAdminUsers = useMatch(ADMIN_USERS_PATH) !== null;
  const onAdminBudgets = useMatch(ADMIN_BUDGETS_PATH) !== null;
  const onAiPrivacy = useMatch(ADMIN_AI_PRIVACY_PATH) !== null;
  const onStartPage = useMatch({ path: '/', end: true }) !== null;
  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <p className="brand">
          <BrandMark />
          Neburyx
        </p>
        <nav aria-label="Main">
          <Links items={administrator ? WORK : NAVIGATION} section={section} assistantTarget={assistantTarget} />
        </nav>
        {administrator ? (
          <nav aria-label="Administration">
            <p className="administration-label">Administration</p>
            <Links items={ADMINISTRATION} section={section} assistantTarget={assistantTarget} />
          </nav>
        ) : null}
      </div>
      <div className="sidebar-bottom">
        {onStartPage ? <HelpMenu items={HELP_ITEMS} /> : null}
        <SourceLine overview={onOverview || onAdminSources || onAdminAudit || onAdminUsers || onAdminBudgets || onAiPrivacy} />
        <IdentityBlock />
      </div>
    </aside>
  );
}
