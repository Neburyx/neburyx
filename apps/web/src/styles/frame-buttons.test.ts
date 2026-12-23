// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sheet = (name: string): string => readFileSync(join(import.meta.dirname, name), 'utf8');
const bodyOf = (css: string, selector: string): string => new RegExp(`(?:^|(?<!,)\\n)${selector.replaceAll('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';

describe('the button of the Assistant’s closed page', () => {
  it('has the size and type of its frame, by a rule more specific than the empty state’s shared one', () => {
    const body = bodyOf(sheet('assistant.css'), '.assistant-locked-card .empty-state-actions a.secondary');
    expect(body).toContain('height: var(--assistant-locked-button-height);');
    expect(body).toContain('padding: 0 var(--space-14);');
    expect(body).toContain('font-size: var(--font-size-body);');
    expect(sheet('tokens.css')).toContain('--assistant-locked-button-height: 37px;');
  });

  it('leaves the shared rule of the empty state at the product’s button height', () => {
    expect(bodyOf(sheet('first-run.css'), '.empty-state-actions a.secondary')).toContain('height: var(--button-height);');
  });
});

describe('the two actions of the first run page', () => {
  it('have the height, sides and type of their frame, on that page only', () => {
    const body = bodyOf(sheet('first-run.css'), '.first-run .empty-state-actions > button.primary,\n.first-run .empty-state-actions > a.secondary');
    expect(body).toContain('height: var(--first-run-button-height);');
    expect(body).toContain('padding: 0 calc(var(--space-20) - var(--border-width));');
    expect(body).toContain('font-size: var(--font-size-body);');
    expect(sheet('tokens.css')).toContain('--first-run-button-height: 44px;');
  });

  it('are a regular label beside a 15 px icon on the first, and a medium one in a lighter border on the second', () => {
    const css = sheet('first-run.css');
    expect(bodyOf(css, '.first-run .empty-state-actions > a.secondary')).toContain('border-color: var(--color-border);');
    expect(bodyOf(css, '.first-run .empty-state-actions > a.secondary')).toContain('font-weight: var(--font-weight-medium);');
    expect(bodyOf(css, '.first-run .empty-state-actions > button.primary .icon')).toContain('width: var(--first-run-demo-icon);');
    expect(sheet('tokens.css')).toContain('--first-run-demo-icon: 15px;');
  });

  it('draw their icons in the colour of their label', () => {
    const body = bodyOf(sheet('first-run.css'), '.first-run .empty-state-actions .icon');
    expect(body).toContain('width: var(--space-16);');
    expect(body).toContain('height: var(--space-16);');
    expect(body).toContain('background: currentColor;');
  });
});
