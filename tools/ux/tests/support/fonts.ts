import type { Locator } from '@playwright/test';

interface PlatformFont {
  readonly familyName: string;
  readonly postScriptName: string;
  readonly isCustomFont: boolean;
  readonly glyphCount: number;
}

/** The fonts the browser drew an element's own text with, as Chromium reports them, by family name: each family, the face's PostScript name, which tells its weight, whether it came from the page's own font files, and how many glyphs it drew. */
export async function drawnFonts(element: Locator): Promise<PlatformFont[]> {
  const page = element.page();
  const marker = `drawn-fonts-${Date.now()}`;
  await element.evaluate((node, name) => node.setAttribute('data-drawn-fonts', name), marker);
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-drawn-fonts="${marker}"]` });
    const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
    return fonts.map(({ familyName, postScriptName, isCustomFont, glyphCount }) => ({ familyName, postScriptName, isCustomFont, glyphCount })).sort((a, b) => a.familyName.localeCompare(b.familyName));
  } finally {
    await session.detach();
    // an element that has left the page takes its mark with it, and the error that matters is the one above
    await element.evaluate((node) => node.removeAttribute('data-drawn-fonts'), undefined, { timeout: 1_000 }).catch(() => undefined);
  }
}
