import { ROLE_PERMISSIONS, type RoleCell } from '@neburyx/contracts';
import { PERMISSION_NAMES, USERS_COPY, roleName } from './users-copy.js';

const ROLES = ['administrator', 'investigator', 'viewer'] as const;

function Cell({ cell }: { readonly cell: RoleCell }) {
  if (cell === 'grant') return <>{USERS_COPY.explicitGrant}</>;
  return (
    <>
      <span aria-hidden="true">{cell === 'yes' ? '✓' : '—'}</span>
      <span className="visually-hidden">{cell === 'yes' ? USERS_COPY.held : USERS_COPY.notHeld}</span>
    </>
  );
}

/** What each role may do, as the policy decides it. */
export function RolePermissions() {
  return (
    <section className="admin-role-permissions">
      <h2>{USERS_COPY.permissions}</h2>
      <p>{USERS_COPY.permissionsNote}</p>
      <table aria-label={USERS_COPY.permissions}>
        <thead>
          <tr>
            <th scope="col">{USERS_COPY.permission}</th>
            {ROLES.map((role) => (
              <th key={role} scope="col">
                {roleName(role)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROLE_PERMISSIONS.map((row) => (
            <tr key={row.capability}>
              <th scope="row">{PERMISSION_NAMES[row.capability]}</th>
              {ROLES.map((role) => (
                <td key={role}>
                  <Cell cell={row[role]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
