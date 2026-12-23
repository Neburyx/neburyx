// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the icons of the first run page', () => {
  it('are bundled Lucide files, which the notices list', () => {
    const notices = readFileSync(join(import.meta.dirname, '../../../../THIRD-PARTY-NOTICES.md'), 'utf8');
    const sheet = readFileSync(join(import.meta.dirname, 'first-run.css'), 'utf8');
    for (const file of ['folder-search', 'file-code-2', 'search', 'git-fork']) {
      expect(sheet, file).toContain(`url('../assets/lucide/${file}.svg')`);
      expect(existsSync(join(import.meta.dirname, '../assets/lucide', `${file}.svg`)), file).toBe(true);
      expect(notices).toContain(` ${file},`);
    }
  });
});
