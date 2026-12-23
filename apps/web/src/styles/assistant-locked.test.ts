// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sheet = (name: string): string => readFileSync(join(import.meta.dirname, name), 'utf8');
const bodyOf = (css: string, selector: string): string => new RegExp(`(?:^|\\n)${selector.replaceAll('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';

describe('the button of the Assistant’s closed page', () => {
  it('has the size and type of its frame, by a rule more specific than the empty state’s shared one', () => {
    const body = bodyOf(sheet('assistant.css'), '.assistant-locked-card .empty-state-actions a.secondary');
    expect(body).toContain('height: var(--assistant-locked-button-height);');
    expect(body).toContain('padding: 0 var(--space-14);');
    expect(body).toContain('font-size: var(--font-size-body);');
    expect(sheet('tokens.css')).toContain('--assistant-locked-button-height: 37px;');
  });

  it('leaves the shared rule, which the first run page draws, at the product’s button height', () => {
    expect(bodyOf(sheet('first-run.css'), '.empty-state-actions a.secondary')).toContain('height: var(--button-height);');
  });
});
