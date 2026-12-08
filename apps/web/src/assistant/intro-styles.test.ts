import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/styles/assistant.css'), 'utf8');

describe('the icon of the intro', () => {
  it('is drawn at the frame\'s size in the accent colour, 10 px above the title', () => {
    const rule = /\.assistant-intro-icon \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(rule).toContain('width: var(--assistant-intro-icon-width);');
    expect(rule).toContain('height: var(--assistant-intro-icon-height);');
    expect(rule).toContain('margin-bottom: var(--space-10);');
    expect(rule).toContain('color: var(--color-accent);');
    const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    expect(tokens).toContain('--assistant-intro-icon-width: 16.667px;');
    expect(tokens).toContain('--assistant-intro-icon-height: 16px;');
  });
});
