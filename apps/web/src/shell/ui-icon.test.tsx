import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { UiIcon } from './ui-icon.js';
import { UI_ICON_SHAPES, type UiIconName } from './ui-icon-shapes.js';

/** Each icon at the one size the screens draw it: the dots and close at 16, the large close at 18, the bar 12 × 16, the rest at 12. */
const SIZES: readonly (readonly [UiIconName, number, number])[] = [
  ['triangle-down', 12, 12],
  ['triangle-up', 12, 12],
  ['triangle-right', 12, 12],
  ['dots', 16, 16],
  ['close', 16, 16],
  ['close-large', 18, 18],
  ['edit', 12, 12],
  ['info', 12, 12],
  ['bar', 12, 16],
  ['key-cmd', 12, 12],
  ['key-shift', 12, 12],
  ['key-option', 12, 12],
  ['key-delete', 12, 12],
  ['key-return', 12, 12],
  ['shield-check', 18, 18],
  ['shield-off', 18, 18],
  ['timer-off', 18, 18],
];
const NAMES = SIZES.map(([name]) => name);

const drawn = (name: UiIconName, className?: string): SVGSVGElement => {
  const svg = render(<UiIcon name={name} className={className} />).container.querySelector('svg');
  if (svg === null) throw new Error('no icon drawn');
  return svg;
};

describe('the UI icon', () => {
  it('has a size here for every icon it draws', () => {
    expect([...NAMES].sort()).toEqual(Object.keys(UI_ICON_SHAPES).sort());
  });

  it.each(SIZES)('draws %s at its size, hidden from assistive technology and never a tab stop', (name, width, height) => {
    const svg = drawn(name);
    expect([svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('viewBox')]).toEqual([`${width}`, `${height}`, `0 0 ${width} ${height}`]);
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('focusable')).toBe('false');
    expect(svg.getAttribute('data-icon')).toBe(name);
    expect(svg.textContent).toBe('');
  });

  it.each(NAMES)('paints every part of %s in the colour of the surrounding text, filled or stroked as drawn', (name) => {
    const parts = [...drawn(name).querySelectorAll('path, circle')];
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) {
      const stroked = part.getAttribute('stroke') !== null;
      expect(stroked ? [part.getAttribute('stroke'), part.getAttribute('fill')] : [part.getAttribute('fill')]).toEqual(stroked ? ['currentColor', 'none'] : ['currentColor']);
    }
  });

  it('rounds the ends and corners of the large close and the key symbols only, as their drawings have them', () => {
    const rounded = (name: UiIconName): boolean => name === 'close-large' || name.startsWith('key-');
    for (const name of NAMES) {
      const parts = [...drawn(name).querySelectorAll('path, circle')];
      expect(parts.map((part) => [part.getAttribute('stroke-linecap'), part.getAttribute('stroke-linejoin')]), name).toEqual(parts.map(() => (rounded(name) ? ['round', 'round'] : [null, null])));
    }
  });

  it('draws the key symbols with a 1 px line', () => {
    for (const name of NAMES.filter((icon) => icon.startsWith('key-'))) expect([...drawn(name).querySelectorAll('path')].map((part) => part.getAttribute('stroke-width')), name).toEqual(['1']);
  });

  it('adds its own class names after the shared one', () => {
    expect(drawn('info', 'ui-icon-note').getAttribute('class')).toBe('ui-icon ui-icon-note');
  });
});
