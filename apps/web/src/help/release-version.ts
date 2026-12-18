/** A release version as the release script gives it: three numbers, no leading `v`. */
const RELEASE_VERSION_RULE = /^\d+\.\d+\.\d+$/;

/**
 * The version of the release this build is, or none: it comes only from the build (`NEBURYX_VERSION` when the web app is built), so a development server, a test and a build from source have none.
 * A value that is not a version is none too, so no other text can reach an address.
 */
export function releaseVersionOf(value: string | undefined): string | undefined {
  return value !== undefined && RELEASE_VERSION_RULE.test(value) ? value : undefined;
}

/** The place of the repository that the documentation links name: the tag of the release the app is, and `main` where the build has no version. */
export function docsRefOf(version: string | undefined): string {
  const known = releaseVersionOf(version);
  return known === undefined ? 'main' : `v${known}`;
}

/** The meta tag of the built page that names the release, which the release script looks for in the image it built; a build with no version has none. */
export const RELEASE_MARK_NAME = 'neburyx-release-version';
