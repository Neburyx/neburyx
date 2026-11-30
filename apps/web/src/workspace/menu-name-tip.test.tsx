import { describe, expect, it } from 'vitest';
import { tipPlace } from './menu-name-tip.js';

const PAGE = { width: 1000, height: 600 };

/** A tip whose text takes `text` pixels on one line, 20 high, and wraps under a narrower limit. */
function tipOf(text: number): HTMLElement {
  const tip = document.createElement('span');
  tip.getBoundingClientRect = () => {
    const limit = tip.style.maxWidth === '' ? text : Math.min(text, Number.parseFloat(tip.style.maxWidth));
    return new DOMRect(0, 0, limit, 20 * Math.ceil(text / limit));
  };
  return tip;
}
const menuAt = (left: number): DOMRect => new DOMRect(left, 100, 248, 300);

describe('where the tip of a cut name stands', () => {
  it.each([
    ['left of the menu where it fits there', 500, 300, 192, ''],
    ['right of the menu where only that side takes it', 100, 300, 356, ''],
  ])('is %s', (_, menu, text, left) => {
    const tip = tipOf(text);
    expect(tipPlace(menuAt(menu), tip, 100, PAGE)).toEqual({ left, top: 100 });
    expect(tip.getBoundingClientRect().height).toBe(20);
  });

  it.each([
    ['left', 600],
    ['right', 150],
  ])('wraps in the wider side, the %s, and stays in the window', (side, menu) => {
    const tip = tipOf(2000);
    const { left, top } = tipPlace(menuAt(menu), tip, 100, PAGE);
    const { width, height } = tip.getBoundingClientRect();
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + width).toBeLessThanOrEqual(PAGE.width);
    expect(side === 'left' ? left + width : left).toBe(side === 'left' ? menu - 8 : menu + 248 + 8);
    expect(height).toBeGreaterThan(20);
    expect(top + height).toBeLessThanOrEqual(PAGE.height);
  });

  it('moves up from the foot of the window', () => {
    expect(tipPlace(menuAt(500), tipOf(300), 590, PAGE).top).toBe(572);
  });
});
