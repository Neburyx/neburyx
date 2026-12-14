import { describe, expect, it } from 'vitest';
import { readLinkFragment } from './link-token.js';

const TOKEN = 'aB3_-'.repeat(8) + 'xyz';

describe('the fragment of an invite link', () => {
  it('gives the token', () => {
    expect(readLinkFragment(`#t=${TOKEN}`)).toEqual({ kind: 'token', token: TOKEN });
  });

  it.each(['', '#', '#section', '#T=abc'])('holds no token where it is %j', (hash) => {
    expect(readLinkFragment(hash)).toEqual({ kind: 'none' });
  });

  it.each([`#t=${TOKEN.slice(1)}`, `#t=${TOKEN}a`, `#t=${TOKEN.slice(1)}=`, `#t=${TOKEN.slice(1)}%`, '#t='])('is a link that cannot be used where it is %j', (hash) => {
    expect(readLinkFragment(hash)).toEqual({ kind: 'malformed' });
  });
});
