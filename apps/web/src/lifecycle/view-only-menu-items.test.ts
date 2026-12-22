import { describe, expect, it } from 'vitest';
import { lifecycleActionsOf } from './menu-items.js';

describe('the investigation menu of a person who can save nothing', () => {
  it.each(['open', 'closed', 'archived'] as const)('offers the items of an %s investigation, every one disabled and with no reason of its own', (status) => {
    const items = lifecycleActionsOf(status, false, false, true);
    expect(items.map((item) => item.id)).toEqual(lifecycleActionsOf(status, false).map((item) => item.id));
    expect(items.every((item) => item.disabled && item.description === undefined)).toBe(true);
  });
});
