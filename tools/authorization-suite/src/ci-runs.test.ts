import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { vitestArguments } from './ci-runs.ts';

const repository = fileURLToPath(new URL('../../../', import.meta.url));

describe('the command that runs the named tests of a package', () => {
  it('names the config file of the package that has one', () => {
    expect(vitestArguments(repository, 'services/api', 'vitest.config.ts', ['src/a.test.ts'])).toEqual(['run', '--config', 'vitest.config.ts', 'src/a.test.ts']);
  });

  it('names none for a package that has no config file', () => {
    expect(vitestArguments(repository, 'ee/evidence', 'vitest.config.ts', ['src/a.test.ts'])).toEqual(['run', 'src/a.test.ts']);
  });
});
