// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(SOURCE, path), 'utf8');
const uncommented = (code: string): string => code.replaceAll(/\/\*.*?\*\//gs, '').replaceAll(/^\s*\/\/.*$/gm, '');
/** an icon class written in code; one built from a part ends in `${`, matches no rule and so is refused too */
const USED = /(?<![-\w.])icon-[a-z0-9]+(?:-[a-z0-9]+)*(?:-?\$\{)?/g;

/** the classes the stylesheets of the product give an image: only those `main.tsx` imports are in the build */
function drawn(): ReadonlySet<string> {
  const sheets = [...read('main.tsx').matchAll(/import '\.\/(styles\/[^']+\.css)'/g)].flatMap(([, path]) => (path === undefined ? [] : [path]));
  const rules = sheets.flatMap((path) => [...uncommented(read(path)).matchAll(/([^{}]+)\{([^{}]*)\}/g)]);
  return new Set(rules.filter(([, , body]) => /--icon:\s*url\(|mask(?:-image)?:[^;]*url\(/.test(body ?? '')).flatMap(([, selector]) => (selector ?? '').match(/(?<=\.)icon-[a-z0-9-]+/g) ?? []));
}

function productFiles(): readonly string[] {
  return readdirSync(SOURCE, { recursive: true, encoding: 'utf8' })
    .map((path) => path.split(sep).join('/'))
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.|^dev\/|^test-support\/|\/test-support\//.test(path));
}

describe('the icons of the product', () => {
  it('have their image in a stylesheet the product loads, not only in one of the development pages', () => {
    const rules = drawn();
    const missing = productFiles().flatMap((path) => (uncommented(read(path)).match(USED) ?? []).filter((name) => !rules.has(name)).map((name) => `${relative('.', path)}: ${name}`));

    expect(missing).toEqual([]);
  });

  it('are looked for in the code and the styles, both of which are there', () => {
    expect(productFiles()).toContain('paths/paths-actions.tsx');
    expect(drawn().has('icon-paths')).toBe(true);
    expect(drawn().has('icon-stand-in-menu-route')).toBe(false);
  });
});
