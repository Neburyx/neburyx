// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { columnWidths, ENTITY_COLUMNS, RELATIONSHIP_COLUMNS } from './columns.js';

const css = (name: string): string => readFileSync(join(import.meta.dirname, '../styles', name), 'utf8');
const pixels = (token: string): number => {
  const found = new RegExp(`${token}: ([^;]+);`).exec(css('tokens.css'))?.[1] ?? '';
  return Number.parseFloat(found);
};

describe('the widths of the table', () => {
  it.each([['entity', ENTITY_COLUMNS], ['relationship', RELATIONSHIP_COLUMNS]] as const)('make the default %s columns as wide as the narrowest drawer that does not scroll sideways', (_name, specs) => {
    const columns = [...columnWidths(specs.filter((spec) => spec.shownByDefault)), pixels('--table-inspect-width')];
    const gap = 16;
    expect(columns.reduce((total, width) => total + width, 0) + gap * (columns.length - 1) + gap * 2).toBe(1251);
  });

  it('pin the last column in a cell 89 px wide, and keep a focused cell clear of both pinned ones', () => {
    expect(pixels('--table-inspect-width') + 32).toBe(pixels('--table-pinned-last'));
    expect(pixels('--table-pinned-first')).toBe(16 + 220);
    expect(css('table.css')).toMatch(/\.table-body\[data-sideways\] \{\s*scroll-padding: var\(--table-head-height\) var\(--table-pinned-last\) 0 var\(--table-pinned-first\);/);
  });

  it('keep each row of the Columns menu 26 px high, so a long property list scrolls rather than squeezing its rows', () => {
    expect(pixels('--table-menu-row')).toBe(26);
    expect(css('table.css')).toMatch(/\.table-columns-row \{[^}]*height: var\(--table-menu-row\);[^}]*flex: none;/);
  });

  it('scroll the property list of the Columns menu in its own 94 px', () => {
    expect(pixels('--table-menu-properties-height')).toBe(94);
    expect(css('table.css')).toMatch(/\.table-columns-properties \{[^}]*max-height: var\(--table-menu-properties-height\);[^}]*overflow-y: auto;/);
  });
});
