import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { loadCommonPasswords } from './common-passwords.js';
import { passwordProblem } from './password-rule.js';

const FIXTURE = new URL('./fixtures/common-passwords.txt', import.meta.url);
const folder = mkdtempSync(join(tmpdir(), 'nbx-list-'));

afterAll(() => rmSync(folder, { recursive: true, force: true }));

const fileOf = (name: string, text: string): URL => {
  writeFileSync(join(folder, name), text);
  return pathToFileURL(join(folder, name));
};

describe('the list of common passwords', () => {
  it('is read from its file, and the rule refuses what it holds', () => {
    const common = loadCommonPasswords(FIXTURE);

    expect(common.size).toBe(3);
    expect(passwordProblem('Synthetic-Common-Phrase', common)).toBe('password-too-common');
    expect(passwordProblem('synthetic-rare-phrase', common)).toBeUndefined();
  });

  it('is the shipped file, whole, with nothing shorter than a password may be', () => {
    const lines = readFileSync(new URL('../../data/common-passwords.txt', import.meta.url), 'utf8').split('\n').filter((line) => line !== '');
    const common = loadCommonPasswords();

    expect(lines.length).toBeGreaterThan(1000);
    expect(common.size).toBe(lines.length);
    expect(lines.every((line) => [...line].length >= 12 && line === line.normalize('NFC').toLowerCase())).toBe(true);
    expect(passwordProblem('1Q2W3E4R5T6Y', common)).toBe('password-too-common');
  });

  it('must be there and hold something long enough to matter', () => {
    expect(() => loadCommonPasswords(pathToFileURL(join(folder, 'absent.txt')))).toThrow(/ENOENT/);
    expect(() => loadCommonPasswords(fileOf('empty.txt', ''))).toThrow('empty');
    expect(() => loadCommonPasswords(fileOf('short.txt', 'password\nqwerty\n'))).toThrow('empty');
  });
});
