import type { AdminUsersResponse, DirectoryUser } from '@neburyx/contracts';
import { SidePanel } from './side-panel.js';
import { IDENTITY_LINES, USERS_COPY, roleName, sensitiveLine } from './users-copy.js';

/** The access of one person, to read: nothing here changes anything. */
export function AccessDrawer({ user, mode, onClose }: { readonly user: DirectoryUser; readonly mode: AdminUsersResponse['mode']; readonly onClose: () => void }) {
  return (
    <SidePanel title={USERS_COPY.viewAccess} closeLabel={USERS_COPY.close} focusKey={user.id} className="access-panel" onClose={onClose}>
    <div className="access-drawer-body">
      <div className="access-drawer-person">
        <p className="access-drawer-name">{user.name}</p>
        <p>{user.email ?? USERS_COPY.noEmail}</p>
        <p>{IDENTITY_LINES[mode]}</p>
      </div>
      <dl className="access-drawer-role">
        <dt>{USERS_COPY.role}</dt>
        <dd>{roleName(user.role)}</dd>
      </dl>
      <h3>{USERS_COPY.assigned}</h3>
      {user.sources.length === 0 ? (
        <p>{USERS_COPY.noSources}</p>
      ) : (
        <ul>
          {user.sources.map((source) => (
            <li key={source.sourceId}>
              <p className="access-drawer-source">{source.name}</p>
              <p>
                {USERS_COPY.sensitive}: {sensitiveLine(user.role, source)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
    </SidePanel>
  );
}
