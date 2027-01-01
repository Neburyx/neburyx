import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workspacePackageDirs } from './workspace.js';

const sourcesOf = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist') return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourcesOf(path);
    return /\.(ts|tsx|mjs|sql)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

describe('the secrets of local accounts', () => {
  it('are named by the identity package and its migration alone, so no other read of people reaches them', () => {
    const identity = workspacePackageDirs().find((directory) => directory.endsWith(join('ee', 'auth')));
    expect(identity).toBeDefined();
    const others = workspacePackageDirs().filter((directory) => directory !== identity);

    // the register of stored results names every table and reads none; the check of the team tables holds the identity package's statements to compare, and runs none
    const naming = others.flatMap(sourcesOf).filter((path) => !path.endsWith(join('architecture', 'stored-results-register.ts')) && !path.endsWith(join('architecture', 'team-tables.ts')) && readFileSync(path, 'utf8').includes('local_credentials'));

    expect(naming.map((path) => relative(join(identity ?? '', '../..'), path))).toEqual([]);
  });
});
