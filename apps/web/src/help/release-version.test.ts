// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { docsRefOf, releaseVersionOf } from './release-version.js';

describe('the release version of a build', () => {
  it.each(['0.2.2', '1.0.0', '10.20.30'])('accepts %s', (value) => {
    expect(releaseVersionOf(value)).toBe(value);
    expect(docsRefOf(value)).toBe(`v${value}`);
  });

  it.each([undefined, '', 'v1.2.3', '1.2', '1.2.3.4', '1.2.3-rc1', ' 1.2.3', '1.2.3\n', '../main', '1.2.x', 'latest'])('has none for %j, so the documentation is main', (value) => {
    expect(releaseVersionOf(value)).toBeUndefined();
    expect(docsRefOf(value)).toBe('main');
  });
});
