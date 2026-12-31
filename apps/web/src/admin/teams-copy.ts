export const TEAMS_COPY = {
  tab: 'Teams',
  loading: 'Loading teams',
  refresh: 'Refresh teams',
  refreshFailed: 'Could not refresh the teams.',
  listChanged: 'The list of teams changed. Start it again to see it as it is now.',
  pages: 'Pages of teams',
  local: { columns: ['Team', 'Members', 'Created (UTC)'], line: 'A team is only a group of people. It grants no access to data.', none: 'No teams yet.' },
  sso: { columns: ['Team (group)', 'Members', 'Last synced at sign-in (UTC)'], line: 'Teams come from the groups in your identity provider. They are read-only here and refresh when each person signs in.', none: 'No teams yet. A team appears when someone in its group signs in.' },
  readOnly: 'Read-only',
  noDate: '—',
  /** The page's own line and tag while the teams of single sign-on are shown. */
  ssoPageLine: 'Roles come from your identity provider. Teams are read-only copies of its groups.',
  ssoTag: 'Single sign-on',
} as const;
