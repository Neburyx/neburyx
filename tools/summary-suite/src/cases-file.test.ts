import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const FILE = resolve(import.meta.dirname, '../cases/cases.yaml');

describe('the file of labelled summaries', () => {
  it('is the one the evaluation records were made with, byte for byte', () => {
    expect(createHash('sha256').update(readFileSync(FILE)).digest('hex')).toBe('70ba66b412f460fdd04270061d89c4410fa2ae232b1e819e28ca49e20472d4ca');
  });
});
