export const STATUS_COPY = {
  menu: (name: string): string => `Actions for ${name}`,
  waiting: 'Not until the list is read again.',
  invites: {
    counting: (own: boolean): string => `Counting the open invites and recovery links ${own ? 'you' : 'they'} made…`,
    count: (invites: number, links: number, own: boolean): string => {
      const who = own ? 'you' : 'they';
      if (invites === 0 && links === 0) return `${own ? 'You have' : 'They have'} no open invites or recovery links to end.`;
      if (links === 0) return `The open invites ${who} made will end (${invites} now).`;
      if (invites === 0) return `The open recovery links ${who} made will end (${links} now).`;
      return `The open invites and recovery links ${who} made will end (${invites} ${invites === 1 ? 'invite' : 'invites'}, ${links} ${links === 1 ? 'recovery link' : 'recovery links'} now).`;
    },
    unread: (own: boolean): string => `How many open invites and recovery links ${own ? 'you' : 'they'} made will end could not be read.`,
  },
  disable: {
    item: 'Disable',
    title: (name: string): string => `Disable ${name}?`,
    lines: ['They are signed out now and can no longer sign in. Their investigations stay where they are.', 'You can enable the account again later. If they lost both sign-in factors, invite them as a new user instead.'],
    own: ['You will be signed out and can no longer sign in. Your investigations stay where they are.', 'Another Administrator can enable your account again.'],
    confirm: 'Disable',
    busy: 'Disabling',
    saved: (name: string): string => `${name} is disabled.`,
    unknown: (name: string): string => `Whether ${name} was disabled is not known here.`,
  },
  enable: {
    item: 'Enable',
    title: (name: string): string => `Enable ${name}?`,
    lines: ['They can sign in again with their password and authenticator code, with the role they had.', 'Nothing that ended when the account was disabled comes back.'],
    confirm: 'Enable',
    busy: 'Enabling',
    saved: (name: string): string => `${name} is enabled.`,
    unknown: (name: string): string => `Whether ${name} was enabled is not known here.`,
  },
} as const;
