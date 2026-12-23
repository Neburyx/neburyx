import { describe, expect, it } from 'vitest';
import { returnPathOf } from './return-path.js';

const ORIGIN = 'https://nbx.example';
const INVESTIGATION = '/explore/0192f000-0000-7000-8000-000000000001';

describe('the page a person is sent back to', () => {
  it.each([
    '/',
    INVESTIGATION,
    '/investigations?tab=views&status=closed&deleted=1',
    '/investigations',
    '/search?source=banking-demo&type=Person&type=Account&mode=name',
    '/patterns',
    '/sources',
    '/assistant',
    '/assistant/0192f000-0000-7000-8000-000000000001',
    '/explore',
    '/claims/entity/person/P-1',
    '/search/../sources',
  ])('keeps %s as a page of the app', (asked) => {
    expect(returnPathOf(asked, ORIGIN)).toBe(new URL(asked, ORIGIN).href.slice(ORIGIN.length));
  });

  it('keeps the value of one sign-in attempt on the start page, in its form and given once', () => {
    const value = 'abcDEF012_-abcDEF012_-';
    expect(returnPathOf(`/?referral=${value}`, ORIGIN)).toBe(`/?referral=${value}`);
    for (const asked of [`/?referral=${value}&referral=${value}`, `/?referral=${value.slice(1)}`, `/?referral=${value}a`, `/?referral=${value.slice(1)}.`, `/?referral=`]) expect(returnPathOf(asked, ORIGIN), asked).toBe('/');
    for (const page of ['/investigations', '/claims/entity/person/P-1', INVESTIGATION]) expect(returnPathOf(`${page}?referral=${value}`, ORIGIN), page).toBe(page);
  });

  it('keeps the page and drops its fragment', () => {
    expect(returnPathOf(`${INVESTIGATION}#node`, ORIGIN)).toBe(INVESTIGATION);
  });

  it.each([
    ['/investigations?q=Jordan+Example&status=closed', '/investigations?status=closed'],
    ['/search?source=banking-demo&q=Jordan%20Example', '/search?source=banking-demo'],
    ['/search?source=Jordan+Example', '/search'],
    [`${INVESTIGATION}?name=Jordan`, INVESTIGATION],
  ])('keeps no words of a person’s from %s', (asked, kept) => {
    expect(returnPathOf(asked, ORIGIN)).toBe(kept);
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
    '/invite',
    '/invite#link-secret',
    '/invite/entity/a/b',
    '/v1/entity/person/P-1',
    '/nowhere',
    '/investigations/0192f000-0000-7000-8000-000000000001',
    '/signing',
    '/dev/fixture',
    '/healthz',
    '/readyz',
    '/%zz',
    `/explore/${'é'.repeat(700)}`,
  ])('keeps / in place of %j', (asked) => {
    expect(returnPathOf(asked, ORIGIN)).toBe('/');
  });
});
