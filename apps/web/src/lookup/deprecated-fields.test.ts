import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the lookup screens', () => {
  it('never read the rounded limits or the flat lines the contract has deprecated', () => {
    const folder = import.meta.dirname;
    const sources = readdirSync(folder).filter((name) => /\.tsx?$/.test(name) && !/\.test\.|fixtures|test-rig/.test(name));
    expect(sources.length).toBeGreaterThan(5);
    for (const name of sources) expect(readFileSync(join(folder, name), 'utf8'), name).not.toMatch(/timeoutSeconds|maxResultKiB|\.lines\b/);
  });
});
