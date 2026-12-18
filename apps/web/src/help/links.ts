import { docsRefOf } from './release-version.js';

export const REPOSITORY_URL = 'https://github.com/Neburyx/neburyx';

/** A `mailto:` address opens the person's mail program; every other target opens in a new tab with no opener and no referrer. */
export const opensInNewTab = (address: string): boolean => !address.startsWith('mailto:');

/** The documentation addresses for the release `version` is, or for `main` when there is none. */
export function docsLinksFor(version: string | undefined) {
  const ref = docsRefOf(version);
  return {
    documentation: `${REPOSITORY_URL}/tree/${ref}/docs`,
    demoData: `${REPOSITORY_URL}/blob/${ref}/docs/try-with-demo-data.md`,
    enterprise: `${REPOSITORY_URL}/discussions`,
    problem: `${REPOSITORY_URL}/issues`,
    installGuide: `${REPOSITORY_URL}/blob/${ref}/docs/install.md`,
    /** The mapping guide at its style rules section, which the legend's "Edit rules in neburyx.yaml" link opens. */
    styleRulesGuide: `${REPOSITORY_URL}/blob/${ref}/docs/mapping-guide.md#style-rules`,
  } as const;
}

/** The build's version; a tool that loads these sources without the build's definitions has none. */
const LINKS = docsLinksFor(typeof __NEBURYX_VERSION__ === 'undefined' ? undefined : __NEBURYX_VERSION__);

export const { styleRulesGuide: STYLE_RULES_GUIDE, ...HELP_LINKS } = LINKS;
