import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the Compare icon of the selection bar', () => {
  const svg = readFileSync(join(process.cwd(), 'src/assets/compare.svg'), 'utf8');
  const css = readFileSync(join(process.cwd(), 'src/styles/compare.css'), 'utf8');

  it('is the frame\'s vector: two 4 by 11 rectangles, at 2 and 9 in a 15 box, stroked 1.2 with butt caps and round joins', () => {
    expect(svg).toContain('viewBox="0 0 15 15"');
    expect(svg).toContain('d="M2 2H6V13H2V2ZM9 2H13V13H9V2Z"');
    expect(svg).toContain('stroke-width="1.2"');
    expect(svg).toContain('stroke-linecap="butt"');
    expect(svg).toContain('stroke-linejoin="round"');
    expect(svg).toContain('fill="none"');
  });

  it('is the one the bar\'s Compare draws', () => {
    expect(css).toMatch(/\.icon-compare \{\s*--icon: url\('\.\.\/assets\/compare\.svg'\);/);
  });
});
