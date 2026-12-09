import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/styles/assistant.css'), 'utf8');

const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
const ruleOf = (selector: string): string => new RegExp(`(^|\\n)${selector.replace(/[.>]/g, (c) => `\\${c}`)} \\{[^}]*\\}`).exec(css)?.[0] ?? '';

describe('the intro of the panel, as frame AS1a draws it', () => {
  it('is one column 20 px in from the thread\'s edges, its blocks 10 px apart', () => {
    const rule = ruleOf('.assistant-intro');
    expect(rule).toContain('flex-direction: column;');
    expect(rule).toContain('gap: var(--space-10);');
    expect(rule).toContain('padding: var(--assistant-intro-inset-top) var(--assistant-intro-inset-x) 0;');
    expect(tokens).toContain('--assistant-intro-inset-top: 8px;');
    expect(tokens).toContain('--assistant-intro-inset-x: 6px;');
  });

  it('draws the icon at the frame\'s size in the accent colour', () => {
    const rule = ruleOf('.assistant-intro-icon');
    expect(rule).toContain('width: var(--assistant-intro-icon-width);');
    expect(rule).toContain('height: var(--assistant-intro-icon-height);');
    expect(rule).toContain('color: var(--color-accent);');
    expect(rule).not.toContain('margin');
    expect(tokens).toContain('--assistant-intro-icon-width: 16.667px;');
    expect(tokens).toContain('--assistant-intro-icon-height: 16px;');
  });

  it('sets the title at 14/20 semibold, the text at 13/18 and the note at 12/16 in the hint colour', () => {
    expect(ruleOf('.assistant-intro h3')).toContain('font-size: var(--font-size-title);');
    expect(ruleOf('.assistant-intro h3')).toContain('font-weight: var(--font-weight-semibold);');
    expect(ruleOf('.assistant-intro h3')).toContain('line-height: var(--assistant-intro-title-line);');
    expect(ruleOf('.assistant-intro > p')).toContain('line-height: var(--assistant-intro-text-line);');
    expect(ruleOf('.assistant-intro > p')).toContain('color: var(--color-workspace-muted);');
    expect(ruleOf('.assistant-intro > .ask-note')).toContain('color: var(--color-flyout-hint);');
    expect(ruleOf('.assistant-intro > .ask-note')).toContain('line-height: var(--assistant-intro-hint-line);');
    expect(ruleOf('.assistant-intro > .ask-note')).toContain('font-size: var(--font-size-small);');
    expect(ruleOf('.assistant-intro h3')).toContain('color: var(--color-text);');
    expect(tokens).toContain('--assistant-intro-title-line: 20px;');
    expect(tokens).toContain('--assistant-intro-text-line: 18px;');
    expect(tokens).toContain('--assistant-intro-hint-line: 16px;');
  });

  it('pads the examples 10 px and spaces their lines 6 px apart, each example 12/17', () => {
    const box = ruleOf('.assistant-examples');
    expect(box).toContain('padding: var(--space-10);');
    expect(box).toContain('gap: var(--space-6);');
    expect(box).toContain('border-radius: var(--radius);');
    expect(box).toContain('font-size: var(--font-size-small);');
    const lead = ruleOf('.assistant-examples p');
    expect(lead).toContain('color: var(--color-flyout-hint);');
    expect(lead).toContain('line-height: var(--assistant-intro-hint-line);');
    const list = ruleOf('.assistant-examples ul');
    expect(list).toContain('color: var(--color-text);');
    expect(list).toContain('gap: var(--space-6);');
    expect(list).toContain('margin: 0;');
    expect(list).toContain('line-height: var(--assistant-intro-example-line);');
    expect(tokens).toContain('--assistant-intro-example-line: 17px;');
  });
});

describe('the icon of the panel heading, as frame AS16 draws it', () => {
  it('is 10 x 9.6 px', () => {
    const rule = ruleOf('.assistant-panel .ask-sparkle');
    expect(rule).toContain('width: var(--assistant-head-icon-width);');
    expect(rule).toContain('height: var(--assistant-head-icon-height);');
    expect(tokens).toContain('--assistant-head-icon-width: 10px;');
    expect(tokens).toContain('--assistant-head-icon-height: 9.6px;');
  });
});
