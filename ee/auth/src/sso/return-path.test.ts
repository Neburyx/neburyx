import { describe, expect, it } from 'vitest';
import { returnPathOf } from './return-path.js';

const ORIGIN = 'https://nbx.example';
const INVESTIGATION = '/investigations/0192f000-0000-7000-8000-000000000001';

describe('the page a person is sent back to', () => {
  it.each(['/', INVESTIGATION, `${INVESTIGATION}?view=2#node`, '/claims/entity/person/P-1', '/search?q=a%20b', '/v1x', '/signing', '/investigations/a/../b'])('keeps %s as a page of the app', (asked) => {
    expect(returnPathOf(asked, ORIGIN)).toBe(new URL(asked, ORIGIN).href.slice(ORIGIN.length));
  });

  it.each([
    undefined,
    '',
    'investigations',
    'https://elsewhere.example/',
    'https://nbx.example/investigations',
    '//elsewhere.example/x',
    '/.//elsewhere.example',
    '/x/..//elsewhere.example',
    '/\\elsewhere.example',
    '/\t/elsewhere.example',
    '/a\r\nSet-Cookie: x=y',
    'javascript:alert(1)',
    '/a%2Fb',
    '/a%5cb',
    '/%2e%2e/v1/me',
    '/v1',
    '/v1/me',
    '/%761/me',
    '/x/../v1/me',
    '/signin',
    '/signin/local',
    '/healthz',
    '/readyz',
    '/%zz',
    `/${'é'.repeat(700)}`,
  ])('keeps / in place of %j', (asked) => {
    expect(returnPathOf(asked, ORIGIN)).toBe('/');
  });
});
