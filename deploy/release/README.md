# deploy/release

How a release image is built and published. A maintainer pushes a version tag; the release workflow ([`.github/workflows/release.yml`](../../.github/workflows/release.yml)) builds the image from that tag and publishes it. The workflow runs on a push of a tag named `v<major>.<minor>.<patch>` and on nothing else, and it changes nothing else: it creates no commit, tag, release or setting.

## What the workflow does, in order

1. Checks out the tag with its full history and installs the dependencies.
2. Checks that the tagged commit has a green CI run: `node deploy/release/release-image.mjs --tag "$GITHUB_REF_NAME" --check-ci`. It reads the runs of `ci.yml` for that commit (a completed run from a push to this repository on `main` that succeeded) and publishes nothing if there is none. See *A tag needs a green CI run* below.
3. Runs `pnpm test:image`, then the README quickstart test (`pnpm test:compose src/compose/readme-quickstart.compose.test.ts`; CI runs it only when the README, `deploy/` or the files the test reads change, so a release runs it too).
4. Makes `skopeo` available (it installs it when the runner image lacks it).
5. Checks the image target: `node deploy/release/release-image.mjs --tag "$GITHUB_REF_NAME" --check-target`.
6. Logs in to the registry with the workflow's own `GITHUB_TOKEN` (no personal token is stored). The job asks for `packages: write` and for `actions: read` (to read the CI runs) in addition to read access to the contents, and for nothing else.
7. Pushes the image: `node deploy/release/release-image.mjs --tag "$GITHUB_REF_NAME" --push`. The script refuses unless `HEAD` is on `origin/main` and the tag points at `HEAD`. It builds one OCI archive for `linux/amd64` and `linux/arm64`, with the build argument `NEBURYX_VERSION` set to the tag without its `v` (see *The version in the app* below) (CI builds the arm64 image only when `pnpm-lock.yaml`, a `package.json` at the root, `.nvmrc`, a file under `deploy/` or `.github/workflows/` changed, as `tools/ci/changed-paths.mjs` decides, and relies on this build otherwise), runs the platform check on it, searches every layer for a release placeholder that was not replaced (a hit stops the run) and checks that the web app's entry page names the release on both platforms (a failure stops the run; see *The version in the app*), then pushes that same archive with `skopeo copy --all` as `<registry>/<image>:<version>` (the tag without its `v`; there is no `latest`). The pushed digest must equal the archive's index digest. The image reference and digest go to the run's summary.

## A tag needs a green CI run

CI runs on pushes to branches and pull requests, and not on tags. A release therefore relies on the run its commit already had on `main`. The release workflow reads the runs of `ci.yml` for the tagged commit (`GET /repos/<owner>/<repo>/actions/workflows/ci.yml/runs?head_sha=<sha>&branch=main&event=push`) and stops before it builds or publishes anything unless one of them is completed with the conclusion `success`, comes from a push and belongs to this repository (a run of a pull request or of a fork whose branch is also named `main` does not count). It never treats an answer it cannot read as green.

A tag pushed while CI still runs for its commit fails this check; run the release again once CI is green. The check by hand, with `GITHUB_TOKEN` set to a token that can read the repository's Actions runs:

```sh
curl -s -H "Authorization: Bearer $GITHUB_TOKEN" "https://api.github.com/repos/<owner>/<repo>/actions/workflows/ci.yml/runs?head_sha=$(git rev-parse v<version>^{commit})&branch=main&event=push" | grep -E '"(conclusion|status)"'
```

A run of the commit with `"status": "completed"` and `"conclusion": "success"` is green; anything else, or no run, publishes nothing.

## The tag in the install docs

The install guide downloads the Community compose files from the release tag, and the docs name the tag of the published image. Before you push a release tag, change the version in all of these to the new one, in the commit that you tag:

- the addresses of the form `https://raw.githubusercontent.com/Neburyx/neburyx/v<version>/deploy/compose/…` in `docs/install.md`, `docs/compose-template.md`, `docs/try-with-demo-data.md` and `docs/ai-preview.md` (the last two hold addresses of the demo-data script, the pack mappings and the packs' Ask files, which the release must contain: they are new files of the repository, so a release made before they were added does not hold them);
- every `NEBURYX_TAG=<version>` and every tag written after the published image's name (`…/neburyx:<version>`) in `docs/install.md`, `docs/compose-template.md`, `docs/demo-stack.md` and `deploy/demo/README.md`.

The addresses name a tag that exists only after the push, so they are not checked against the network. Two checks catch a forgotten change. The unit tests of the API (`pnpm test:unit:api`, file `services/api/src/readme/no-clone-install.test.ts`) fail when the docs name more than one tag, when a tag shown for the image differs from the one in the addresses, or when an address names a file that is not in the repository. The README quickstart test that this workflow runs (`readme-quickstart.compose.test.ts`) fails the release, before anything is published, when the tag being released is not the tag the install guide names.

## The version in the app

The app knows its release from the build and from nothing else. The release script passes the tag without its `v` to the image build as `--build-arg NEBURYX_VERSION=<version>`; the Dockerfile declares it empty, and the web build reads it (`apps/web/vite.config.ts`). The documentation links of the app (the first-run page's "Connect your Neo4j", the Help menu, the legend's link to the mapping guide) then name the tag of that release, for example `https://github.com/Neburyx/neburyx/blob/v<version>/docs/install.md`. A build that is given no version (`pnpm dev`, the tests, `docker build` from a clone, the CI image) links to `main` instead. Only a production build reads `NEBURYX_VERSION`; the development server and the other modes ignore it. A value that is not three numbers stops a production build, with no fallback to `main`.

The web build also writes the version into the entry page as `<meta name="neburyx-release-version" content="<version>">`. After the build, in a dry run as well as in a push, the script unpacks the archive and runs `node deploy/docker/check-release-version.mjs <folder> <version>`. For each of `linux/amd64` and `linux/arm64` it applies that platform's layers in order and reads `app/web/index.html` as the last layer left it (a later layer that replaces or removes the page counts), and it stops before anything is pushed unless that page holds the meta tag with exactly the version of the tag. The check refuses a page of another release, no page (also where a later layer removed it or put a link in its place), more than one release mark or a mark outside the head, a mark that is only text (in a comment, a script, a textarea or an attribute) and not a `<meta>` element that an HTML parser (`parse5`, a development dependency of the repository) finds, a path written another way for the same page (`app/web/./index.html`), a platform that is missing, every image of a platform that does not pass, a layer that is not a readable tar, and the tag in some other file. An image whose build argument did not reach the web build therefore cannot be published. Because the version comes from the tag, no file of the repository holds a version for this: nothing in the app's source names one. The files of *The tag in the install docs* above are still changed by hand.

## The image target

[`image-target.json`](image-target.json) names the registry host (`registry`) and the image path (`image`). It is the only place either appears. Both are chosen. If either field contains the release placeholder text `NEBURYX_RELEASE_PLACEHOLDER_` anywhere in its value, or is empty or blank, `--check-target` and `--push` exit `1` and the workflow stops at step 5, before it logs in.

## The upgrade test

Before a tag is pushed, run the upgrade test once on the commit to tag. It starts the previous published image on the demo stack, saves work (an investigation, its draft and a named view), changes the image to the build under test, and checks that the saved work is kept, that every migration the previous image did not have is applied once, and that the previous image starts again after the rollback script of [`docs/audit-storage.md`](../../docs/audit-storage.md#going-back) has been run on the upgraded database. A migration that drops or rewrites saved work makes it fail. It is not part of the push checks: it does nothing unless the previous image is named, because it pulls that image.

```bash
NEBURYX_UPGRADE_FROM=<the previous release image, with its tag> \
NEBURYX_UPGRADE_RECORD_DIR=<a folder outside this repository> \
pnpm test:compose src/compose/upgrade.compose.test.ts
```

`NEBURYX_UPGRADE_FROM` is the full reference of the previous release image, with its tag. `NEBURYX_UPGRADE_RECORD_DIR` makes the run write `<UTC date-time>-<short commit>[-dry-run].json` and `.md` there, naming both images, the digest of the previous one, the migrations the database held before and after, the migrations each image ships and the result of each check; a check that did not run is recorded as failed. The run refuses a working tree with uncommitted changes; `NEBURYX_UPGRADE_DRY_RUN=1` allows one, adds `-dry-run` to the names and marks the record "Dry run: does not count."

A second file covers an installation that has sign-in on. It starts the previous published image with the banking demo graph, has an Administrator, an Investigator and a Viewer join and save work, and upgrades by the steps an operator is given. It checks that nobody reads anything before a grant, that each role then gets what its role allows with `pii` values masked unless a person who may turn masking off asks for them, that an export file made before is refused, that `verify-audit` passes and that a `hidden_types` rule takes effect; then it goes back with the script of [audit storage](../../docs/audit-storage.md#going-back) and checks that the previous image starts with the saved work and every audit event. Last, it upgrades a second time, which starts only once the mapping file hides the recorded types again. It reads the previous release's compose file and demo mapping from the git tag named after the image's tag, pulls the image only when it is not on the machine, and does nothing unless the image is named.

```bash
NEBURYX_SIGN_IN_UPGRADE_FROM=<the previous release image, with its tag> \
pnpm test:compose src/compose/upgrade-sign-in.compose.test.ts
```

## Local dry run

A dry run builds the image the way the workflow does and publishes nothing. It needs Docker with Buildx.

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm test:image
```

```bash
node deploy/release/release-image.mjs --tag v0.1.0 --dry-run
```

The last command builds one OCI archive for both platforms, runs the platform check, the left-over placeholder search and the release version check on it (the web app of each platform must name `0.1.0` here), and prints `dry run: nothing was published`. A release placeholder left anywhere in the image, or a web app that does not name the release on either platform, makes the dry run fail. It makes no push, no login and no `skopeo` call.
