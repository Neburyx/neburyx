import type { TestUser } from './users.js';

const escape = (text: string): string => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title>` +
  `<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}button{display:block;width:100%;margin:.5rem 0;padding:.75rem;text-align:left;font:inherit}</style>` +
  `</head><body><h1>${escape(title)}</h1><p>Test identity provider. Synthetic people, no passwords.</p>${body}</body></html>`;

export const signInPage = (action: string, users: readonly TestUser[]): string =>
  page(
    'Sign in',
    `<form method="post" action="${escape(action)}">` +
      users
        .map((user) => `<button name="user" value="${escape(user.subject)}">${escape(user.name)} — ${escape(user.groups.join(', ') || 'no group')}</button>`)
        .join('') +
      `<button name="cancel" value="yes">Cancel</button></form>`,
  );

export const signOutPage = (form: string): string =>
  page('Sign out', `${form}<button autofocus type="submit" form="op.logoutForm" name="logout" value="yes">Sign out</button>`);

export const signedOutPage = (): string => page('Signed out', '');
