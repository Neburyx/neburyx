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
    lines: ['They are signed out now and can no longer sign in. Their investigations stay where they are.', 'You can enable the account again later. If they lost both sign-in factors, invite them as a new user instead and then transfer their investigations.'],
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
  transfer: {
    item: 'Transfer investigations…',
    title: 'Transfer investigations',
    line: (name: string, signInName: string): string => `Move all of ${name}’s investigations (sign-in name ${signInName}) to another user. Use it for someone who lost both sign-in factors and was invited again as a new user.`,
    to: 'Move to',
    choose: 'Choose a person',
    recipient: (name: string, signInName: string, role: string): string => `${name} · ${signInName} · ${role}`,
    reading: 'Reading the people who can receive them…',
    nobody: 'Nobody can receive them. Invite an Investigator or an Administrator first.',
    own: (name: string): string => `${name}’s investigations become yours, and you will be able to open them, subject to your own access to their sources.`,
    confirm: 'Transfer',
    busy: 'Transferring',
    saved: (from: string, to: string): string => `${to} now owns ${from}’s investigations.`,
    unknown: (name: string): string => `Whether ${name}’s investigations were moved is not known here.`,
    elsewhere: 'Nothing was moved. This account or the person chosen has changed since the list was read. Reload to see them as they are now.',
    notRecorded:
      'Nothing was moved, because the transfer could not be recorded. Ask the person who runs this installation to look at the audit log. Where there are very many investigations, the time allowed to record them is theirs to raise; see docs/identity.md.',
  },
} as const;
