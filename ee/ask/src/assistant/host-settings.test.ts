import { describe, expect, it } from 'vitest';
import { CEILING_LIMITS, ceilingsOf } from './host-ceilings.js';
import { ASSISTANT_VARIABLES, readAssistantSettings } from './settings.js';

describe('the defaults of the ceilings come from the settings, and one above its ceiling refuses the turn', () => {
  it('takes the library page limit, the product limit of a read by references and one read at a time by default', () => {
    const read = readAssistantSettings({});
    expect(read.ok && ceilingsOf(read.settings)).toMatchObject({ steps: 4, pages: 5, references: 100, concurrentReads: 1, reads: 20 });
  });

  it.each([
    [ASSISTANT_VARIABLES.maxPages, '21'],
    [ASSISTANT_VARIABLES.maxReferences, '101'],
    [ASSISTANT_VARIABLES.concurrentReads, '3'],
    [ASSISTANT_VARIABLES.maxSteps, '9'],
  ])('refuses %s above its ceiling at the start, naming the setting and not the value', (name, value) => {
    const read = readAssistantSettings({ [name]: value });
    expect(read).toMatchObject({ ok: false });
    expect(JSON.stringify(read)).toContain(name);
    expect(JSON.stringify(read)).not.toContain(`${value}`.padStart(3, '#'));
  });
});

describe('the limits of the ceilings name the settings they come from', () => {
  it('names a setting of the assistant for each ceiling the operator can change, and the product maximum for hops', () => {
    expect([CEILING_LIMITS.steps, CEILING_LIMITS.pages, CEILING_LIMITS.references, CEILING_LIMITS.concurrentReads].map((limit) => limit.setting)).toEqual([ASSISTANT_VARIABLES.maxSteps, ASSISTANT_VARIABLES.maxPages, ASSISTANT_VARIABLES.maxReferences, ASSISTANT_VARIABLES.concurrentReads]);
    expect(CEILING_LIMITS.rows.setting).toBe(ASSISTANT_VARIABLES.maxRows);
    expect(CEILING_LIMITS.hops.max).toBe(4);
    const read = readAssistantSettings({});
    expect(read.ok && ceilingsOf(read.settings).hops).toBe(4);
  });
});
