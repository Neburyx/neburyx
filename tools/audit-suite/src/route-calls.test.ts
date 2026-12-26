import { describe, expect, it } from 'vitest';
import { missingFrom } from './route-calls.js';

describe('the count of the rows stored with an answer', () => {
  it('names a row stored less often than a call writes it', () => {
    expect(missingFrom(['b success', 'a success'], ['a success', 'b success'])).toEqual([]);
    expect(missingFrom(['a success', 'b success'], ['a success', 'a success'])).toEqual(['a success']);
    expect(missingFrom([], ['a success'])).toEqual(['a success']);
  });
});
