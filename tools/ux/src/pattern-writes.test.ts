import { describe, expect, it } from 'vitest';
import { isPatternWrite } from './pattern-writes.ts';

const ID = '0192f000-0000-7000-8000-000000000001';

describe('the requests that change a saved pattern', () => {
  it.each([
    ['POST', '/v1/patterns'],
    ['PUT', `/v1/patterns/${ID}`],
    ['DELETE', `/v1/patterns/${ID}`],
    ['POST', `/v1/patterns/${ID}/copy`],
  ])('count %s %s', (method, pathname) => {
    expect(isPatternWrite(method, pathname)).toBe(true);
  });

  it.each([
    ['GET', '/v1/patterns'],
    ['GET', `/v1/patterns/${ID}`],
    ['POST', '/v1/patterns/preview'],
    ['POST', '/v1/patterns/validate'],
    ['POST', '/v1/patterns/run'],
    ['POST', `/v1/patterns/${ID}/run`],
  ])('leave out %s %s', (method, pathname) => {
    expect(isPatternWrite(method, pathname)).toBe(false);
  });
});
