import { PENDING_COPY } from './invites-copy.js';
import { USERS_COPY } from './users-copy.js';

export type AdminView = 'users' | 'invites';

export interface AdminViews {
  readonly view: AdminView;
  readonly show: (view: AdminView) => void;
  /** Each count is shown once an answer has given it. */
  readonly users: number | undefined;
  readonly invites: number | undefined;
}

export function AdminTabs({ view, show, users, invites }: AdminViews) {
  const tabs = [
    ['users', USERS_COPY.table, users],
    ['invites', PENDING_COPY.tab, invites],
  ] as const;
  return (
    <nav className="admin-tabs" aria-label={PENDING_COPY.views}>
      {tabs.map(([name, label, count]) => (
        <button key={name} type="button" className="admin-tab" aria-current={view === name ? 'page' : undefined} onClick={() => show(name)}>
          {count === undefined ? label : `${label} · ${count}`}
        </button>
      ))}
    </nav>
  );
}
