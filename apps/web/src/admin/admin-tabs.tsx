import { useEffect, useRef, type RefObject } from 'react';
import { PENDING_COPY } from './invites-copy.js';
import { TEAMS_COPY } from './teams-copy.js';
import { USERS_COPY } from './users-copy.js';

export type AdminView = 'users' | 'invites' | 'teams';

export interface AdminViews {
  readonly view: AdminView;
  readonly show: (view: AdminView) => void;
  /** Each count is shown once an answer has given it. */
  readonly users: number | undefined;
  readonly invites: number | undefined;
  readonly teams: number | undefined;
  /** False where people sign in through a provider, which keeps no invites here. */
  readonly invited: boolean;
  /** Set by a switch of view: the tabs drawn next take the focus, the pressed one having left with its view. */
  readonly switched: RefObject<boolean>;
}

export function AdminTabs({ view, show, users, invites, teams, invited, switched }: AdminViews) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!switched.current) return;
    switched.current = false;
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }, [switched]);
  const tabs = [
    ['users', USERS_COPY.table, users],
    ...(invited ? ([['invites', PENDING_COPY.tab, invites]] as const) : []),
    ['teams', TEAMS_COPY.tab, teams],
  ] as const;
  return (
    <nav ref={nav} className="admin-tabs" aria-label={PENDING_COPY.views}>
      {tabs.map(([name, label, count]) => (
        <button key={name} type="button" className="admin-tab" aria-current={view === name ? 'page' : undefined} onClick={() => {
          if (view === name) return;
          switched.current = true;
          show(name);
        }}>
          {count === undefined ? label : `${label} · ${count}`}
        </button>
      ))}
    </nav>
  );
}
