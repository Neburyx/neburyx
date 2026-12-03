import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const tests = join(import.meta.dirname, '..', 'tests');
const specs = readdirSync(tests).filter((name) => name.endsWith('.spec.ts'));

/** A fixture stays on the source until a reset, and a spec that opens an entity by hand reads from it, so every spec that sets one puts it back after each of its tests. */
const setsFixture = (text: string): boolean => /import\s*\{[^}]*\bopenFixture\b[^}]*\}\s*from\s*'\.\/support\/states(\.ts)?'/.test(text) || /import\s*\{[^}]*\bopened\b[^}]*\}\s*from\s*'\.\/support\/fixture-shape(\.ts)?'/.test(text);
const resetsAfterEach = (text: string): boolean => /afterEach[\s\S]*__support\/reset/.test(text);

describe('the specs that set a named fixture on the source', () => {
  const setting = specs.filter((name) => setsFixture(readFileSync(join(tests, name), 'utf8')));

  it('are found', () => {
    expect(setting.length).toBeGreaterThan(3);
    expect(setting).toContain('closed-pill.spec.ts');
  });

  it.each(setting)('%s resets the source after each test', (name) => {
    expect(resetsAfterEach(readFileSync(join(tests, name), 'utf8'))).toBe(true);
  });

  it('is told apart from a spec that does not reset', () => {
    expect(setsFixture("import { openFixture } from './support/states.ts';")).toBe(true);
    expect(setsFixture("import { openFixture } from './support/workspace.ts';")).toBe(false);
    expect(resetsAfterEach("test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));")).toBe(true);
    expect(resetsAfterEach("await page.request.post('/__support/reset');")).toBe(false);
  });
});
