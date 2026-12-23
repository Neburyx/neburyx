// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, '../styles/workspace.css'), 'utf8');

describe('the inspector stylesheet', () => {
  it('breaks a long value inside the panel instead of scrolling sideways', () => {
    const block = /\.inspector \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(block).toContain('overflow-wrap: anywhere;');
    expect(block).not.toMatch(/white-space:\s*nowrap/);
  });

  it('draws the selected tab in the accent colour and bold, with no line under it, as the frames do', () => {
    const selected = /\.inspector-tab\[aria-selected='true'\] \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(selected).toContain('color: var(--color-accent);');
    expect(selected).toContain('font-weight: var(--font-weight-semibold);');
    expect(selected).not.toContain('border');
    expect(/\.inspector-tabs \{([^}]*)\}/.exec(css)?.[1]).toContain('justify-content: space-between;');
  });

  it('sets a property value left in a second column', () => {
    expect(/\.inspector-row dt \{([^}]*)\}/.exec(css)?.[1]).toContain('flex: 0 1 var(--inspector-label-width);');
    expect(/\.inspector-row dd \{([^}]*)\}/.exec(css)?.[1]).not.toContain('text-align: right;');
  });

  it('keeps the narrower label column of the relationship dock', () => {
    const dock = readFileSync(join(import.meta.dirname, '../styles/evidence.css'), 'utf8');
    expect(/\.evidence-panel \{([^}]*)\}/.exec(dock)?.[1]).toContain('--inspector-label-width: var(--evidence-label-width);');
    expect(/\.inspector-row dt \{([^}]*)\}/.exec(css)?.[1]).toContain('overflow-wrap: anywhere;');
  });

  it('sets a neighbor count at the far end of its line, not in the value column', () => {
    expect(/\.inspector-section \.inspector-row \{([^}]*)\}/.exec(css)?.[1]).toContain('justify-content: space-between;');
    expect(/\.inspector-section \.inspector-row dd \{([^}]*)\}/.exec(css)?.[1]).toContain('text-align: right;');
  });

  it('marks a pinned entity by an outline as well as a fill', () => {
    expect(/\.inspector-icon-action\[data-pinned='true'\] \{([^}]*)\}/.exec(css)?.[1]).toContain('box-shadow: inset');
  });

  it('gives a row copy button no width, shows it on the pointer or the keyboard, and leaves it in its place without hover', () => {
    const at = /\.inspector-row > \.copy-button-wrap \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(at).toContain('position: absolute;');
    expect(at).toContain('opacity: 0;');
    expect(at).not.toMatch(/display:\s*none|visibility/);
    expect(/\.inspector-row:hover > \.copy-button-wrap,\s*\.inspector-row > \.copy-button-wrap:focus-within,\s*\.inspector-row > \.copy-button-wrap:has\(\[data-shown\]\) \{([^}]*)\}/.exec(css)?.[1]).toContain('opacity: 1;');
    const touch = /@media \(hover: none\) \{\s*\.inspector-row > \.copy-button-wrap \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(touch).toContain('position: static;');
    expect(touch).toContain('opacity: 1;');
  });
});
