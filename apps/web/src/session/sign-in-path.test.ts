import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { me } from '../test-utils.js';
import { isEmergencyAccount, LOCAL_SIGN_IN_PATH, SIGN_IN_PATH, signInPathOf } from './sign-in-path.js';

const principal = (localAccount: true | undefined) => ({ id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Ada', role: 'administrator' as const, ...(localAccount === undefined ? {} : { localAccount }) });

describe('where a person signs in again', () => {
  it.each([
    ['the local account with single sign-on', me({ identityMode: 'sso', principal: principal(true) }), true, LOCAL_SIGN_IN_PATH],
    ['a person of the provider', me({ identityMode: 'sso', principal: principal(undefined) }), false, SIGN_IN_PATH],
    ['a person with a password of their own', me({ identityMode: 'user_based', principal: principal(true) }), false, SIGN_IN_PATH],
    ['nobody, where nobody signs in', me({ identityMode: 'none' }), false, SIGN_IN_PATH],
  ])('says for %s', (_who, answer, emergency, path) => {
    expect(isEmergencyAccount(answer)).toBe(emergency);
    expect(signInPathOf(answer)).toBe(path);
  });

  it('says the ordinary page where who is signed in is not known', () => {
    expect(signInPathOf(undefined)).toBe(SIGN_IN_PATH);
  });
});

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every source file of the application that is not a test, by its path under `src`. */
function sources(folder = SRC): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [relative(SRC, path)] : [];
  });
}

const using = (word: string): string[] => sources().filter((file) => readFileSync(join(SRC, file), 'utf8').includes(word)).sort();

describe('what leads to the page of the emergency account', () => {
  it('is nothing the application shows: its address is written in one module, and only the gate and the chooser use it', () => {
    expect(using('signin/local')).toEqual(['session/sign-in-path.ts']);
    expect(using('LOCAL_SIGN_IN_PATH')).toEqual(['session/sign-in-path.ts', 'sign-in/sign-in-gate.tsx']);
    expect(using('signInPathOf')).toEqual(['session/session-watch.tsx', 'session/sign-in-path.ts', 'shell/identity-block.tsx', 'sign-in/denied-pages.tsx', 'workspace/rail-identity.tsx']);
  });
});
