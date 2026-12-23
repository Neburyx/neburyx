// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sheet = (name: string): string => readFileSync(join(import.meta.dirname, name), 'utf8');
const FIRST_RUN = sheet('first-run.css');
const bodyOf = (selector: string): string => new RegExp(`(?:^|\\n)${selector.replace(/[.()>[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(FIRST_RUN)?.[1] ?? '';
const lengthOf = (token: string): string | undefined => new RegExp(`--${token}:\\s*([^;]+);`).exec(sheet('tokens.css'))?.[1];

describe('the first run page as its frame draws it', () => {
  it('centres one column of 32 px steps in the room under the heading', () => {
    expect(bodyOf('.first-run')).toContain('flex: 1;');
    expect(bodyOf('.first-run')).toContain('gap: 0;');
    expect(bodyOf('.first-run')).toContain('padding: 0 var(--space-8);');
    for (const declaration of ['flex: 1;', 'justify-content: center;', 'align-items: center;', 'gap: var(--space-32);']) expect(bodyOf('.first-run-body')).toContain(declaration);
  });

  it('has the sizes of the frame', () => {
    const sizes = {
      'first-run-title-size': '24px', 'first-run-title-line': '29px', 'first-run-line': '20px', 'first-run-tile-size': '64px', 'first-run-tile-radius': '12px', 'first-run-tile-icon': '30px',
      'first-run-heading-size': '32px', 'first-run-heading-line': '40px', 'first-run-sentence-size': '16px', 'first-run-sentence-line': '26px',
      'first-run-column-width': '800px', 'first-run-sentence-width': '640px', 'first-run-setup-width': '600px', 'first-run-command-height': '48px', 'first-run-steps-width': '880px',
    };
    for (const [token, length] of Object.entries(sizes)) {
      expect(lengthOf(token), token).toBe(length);
      expect(FIRST_RUN, token).toContain(`var(--${token})`);
    }
  });

  it('keeps the status of the copy button out of the column, where it moves nothing', () => {
    expect(bodyOf('.setup-note')).toContain('position: relative;');
    expect(bodyOf('.setup-note .setup-status')).toContain('position: absolute;');
  });

  it('draws the copy icon bare, at 16 px inside a 24 px target', () => {
    const button = bodyOf('.setup-command button.secondary');
    for (const declaration of ['width: var(--space-24);', 'height: var(--space-24);', 'border: 0;', 'background: transparent;']) expect(button).toContain(declaration);
    expect(bodyOf('.setup-command .icon')).toContain('width: var(--space-16);');
  });

  it('changes the shared heading, tag and empty state on this page only', () => {
    const shared = /(?:^|\n|,\n)\.(page-heading|page-title|empty-state)[^{]*\{[^}]*var\(--first-run/;
    expect(FIRST_RUN).not.toMatch(shared);
  });
});
