export const STATUS_COPY = {
  menu: (name: string): string => `Actions for ${name}`,
  disable: {
    item: 'Disable',
    title: (name: string): string => `Disable ${name}?`,
    lines: ['They are signed out now and can no longer sign in. Their investigations stay where they are.', 'You can enable the account again later. If they lost both sign-in factors, invite them as a new user instead.'],
    own: ['You will be signed out and can no longer sign in. Your investigations stay where they are.', 'Another Administrator can enable your account again.'],
    confirm: 'Disable',
    busy: 'Disabling',
    saved: (name: string): string => `${name} is disabled.`,
    unknown: (name: string): string => `Whether ${name} was disabled is not known here. The list shows the accounts as stored now.`,
  },
  enable: {
    item: 'Enable',
    title: (name: string): string => `Enable ${name}?`,
    lines: ['They can sign in again with their password and authenticator code, with the role they had.', 'Nothing that ended when the account was disabled comes back.'],
    confirm: 'Enable',
    busy: 'Enabling',
    saved: (name: string): string => `${name} is enabled.`,
    unknown: (name: string): string => `Whether ${name} was enabled is not known here. The list shows the accounts as stored now.`,
  },
} as const;
