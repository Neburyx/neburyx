# Kit artifacts

The product uses eight libraries of the Neburyx Kit (`@neburyx-kit/*`, Apache-2.0). This page says
where they come from, how a build checks them, how to move to a new version and what the licence
check covers.

## Where the libraries come from

Three ways to fetch them were considered:

| Way | Verdict |
|---|---|
| The public npm registry | The right long-term home. Not available until the libraries repository is public. |
| GitHub Packages | Needs a credential on every build, CI job and image build. Refused: a clean clone must install with no secret. |
| Checksummed tarballs in this repository | Chosen for now. |

The project owner decided on 2026-12-02: tarballs now, the public npm registry once the libraries
repository is public. Nothing is published to a registry by this project: the vendored tarballs, each checked against its SHA-256, are the only way the product obtains the libraries. The tarballs live in `vendor/neburyx-kit/`, next to `checksums.txt`, which
lists each file, its SHA-256, its package name and version and its licence.

Eight tarballs are vendored: `contracts`, `llm-runtime`, `llm-providers`, `grounded-answers`,
`agent-kit`, `evals`, `graph-analysis` and `screening`. The product depends directly on the first
six (through `tools/kit-artifacts`). `agent-kit` imports `graph-analysis` and `screening` at run
time, so those two are pinned through `overrides` as well. `services/api` imports `screening` itself,
to check the watchlists an operator approves, and declares it in its own manifest; its `testing` entry
is imported by test files of `services/api` only. Nothing else imports `screening`: not `ee/`, not
another package, not a tool, and no other manifest names it. Nothing in the product imports
`graph-analysis` at run time and no manifest names it outside the one test-only case in `ee/ask`: it is reached only through `agent-kit`, whose runner factory `createStarterAnalysisRunner` the one module `ee/assistant-agent/src/starter-analysis.ts` calls. The live Assistant offers the analysis tools as its starter tools, as [the AI preview](ai-preview.md#the-analysis-tools) describes; with `get_elements`, they are the only starter tools of the kit it offers. A unit test of `tools/workspace-checks` (`kit-imports`, in the `rest` group of the CI unit tests) fails if that changes.

The four analysis factories adopted are `createFindCyclesTool`, `createRankAndGroupTool`, `createFlowSummaryTool` and `createSharedIdentifiersTool`, with `createStarterAnalysisRunner` for the runner. `installAnalysisTools` (`ee/assistant-agent/src/analysis-installer.ts`) registers a tool on the host dispatch only when the source declares the roles it stands on: the two shape tools (`find_cycles` and `rank_and_group`) read the projection's shape and need no mapped role, so the dispatch can register them for a source that declares none, and the other two need the roles the mapping gives. Registration on the dispatch is not the same as being offered by a live Assistant, which also depends on the Assistant being on and on the turn holding a read for the tool to analyse.

The tool catalogue lists only the product's own tools. The product's template tool `expand` keeps
its name and is not the starter tool of the same name in the kit.

Every `@neburyx-kit/*` name is mapped to its tarball by `overrides` in `pnpm-workspace.yaml`, so the
lockfile records a `file:` resolution with an integrity hash for each.

## What a build checks

- `pnpm install` runs `node tools/kit-artifacts/verify.mjs` first (the root `preinstall` script). At install time it leaves the lockfile to pnpm, which rewrites it during a version change; the lockfile part runs with `--lockfile`.
  It fails, naming the package, when a checksum is wrong or missing, when a tarball is absent or
  extra, when a tarball's own name, version or licence differs from `checksums.txt`, or when an
  override or dependency does not match.
- CI runs the check with `--lockfile` as its own job, before any install (`kit-artifacts`).
- The check also reads `pnpm-lock.yaml`: its overrides, and a `file:` resolution with a sha512 integrity for each of the eight, and nothing else under `@neburyx-kit/`. A kit name in another form in the workspace file, in the root manifest or in a `.pnpmfile.cjs` fails it.
- With `--lockfile` the check also follows every importer and every snapshot of `pnpm-lock.yaml` that resolves a kit package: each must resolve to a `file:` tarball under `vendor/neburyx-kit/` that has a line in `checksums.txt`, and an importer's specifier must name the same file. A registry version, a git address, a URL, a link or an unlisted file fails it, naming the importer or snapshot and the package. The same check runs alone as `node tools/kit-artifacts/resolutions.mjs`; the install-time run (no `--lockfile`) leaves it out.
- pnpm also checks the lockfile integrity of each tarball. Its message does not name the package,
  which is why the project check runs first.
- The image build copies the repository, so `vendor/` is in the build context before the install.

Run it by hand, with the lockfile part, as `pnpm check:kit-artifacts`.

## What the contract suites check

The checksum check proves that the artifacts are the ones recorded. It does not prove that they still
behave as Neburyx relies on. The CI job `kit-contracts` runs the suites the libraries ship against the
installed artifacts, after `kit-artifacts` (`needs`) and a frozen install. Run it by hand, after a frozen
install, as `pnpm check:kit-contracts`:

1. It builds the workspace packages the product conformance files import.
2. It runs `pnpm --filter @neburyx/kit-artifacts test:kit-contracts`. Its first line names the six direct
   packages with the versions read from their installed manifests. The suites are in
   `tools/kit-artifacts/contracts/`: the `contracts` and `evals` fixture suites, the `llm-runtime`
   conformance cases on its reference rig, a scripted agent turn through the installed loop checked
   against an independently written tool allowlist, the framework versions against their record, and the
   `grounded-answers` statement-check contract.
3. It runs the three conformance files of the product's text-model adapters from their own packages.

A pass means every suite ran against the artifacts that the checksum check verified and the product's
adapters still meet the conformance cases. A failure names the suite and the case, the fixture or the
rule, never a value. A failure after a version change means the new artifact changed a contract:
read the release notes of the library before touching the suite.

The allowlist test of the Assistant (`ee/ask/src/assistant/tool-allowlist.test.ts`) stays in the
`unit` job (the `rest` group), under each domain pack, and fails when a tool outside its list is offered.

## Licences and notices

`pnpm check:kit-licences` (CI job `licences`) checks every production package of the workspace:

- The eight public-registry packages that `graph-analysis` brings (the five graphology packages, `mnemonist`, `obliterator` and `pandemonium`) must be in the production tree and in the notices.
- Each licence is one of MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, BlueOak-1.0.0 or 0BSD.
- The exceptions are listed in `tools/kit-artifacts/licence-exceptions.txt`, one exact package
  and version each, bound to every full dependency path that brings it in (one line for each path), with who approved it and why.
  A new package under another licence still fails, and so does an exception whose package moved to
  another path.
- Each vendored tarball carries a LICENSE (Apache-2.0) and a NOTICE.
- `THIRD-PARTY-NOTICES.md` lists the eight libraries, the graphology packages they pull in (MIT) and
  every excepted package; `NOTICE` points to it.

## Moving to a new version

1. Take the new tarballs from a tagged release of the libraries. Confirm that the release records a
   passing archive scan for each exact SHA-256 and that the SHA-256 equals the one published with
   the release.
2. Replace the files in `vendor/neburyx-kit/` and update `checksums.txt`.
3. Update the `overrides` in `pnpm-workspace.yaml` and the dependencies in
   `tools/kit-artifacts/package.json`. The test of the vendored files reads the names, versions and SHA-256s from `checksums.txt`. The failure cases in `tools/kit-artifacts/src/verify.test.ts` use `contracts`, `evals` and `screening` at their current versions, so they need an edit only when one of those three moves.
4. Run `pnpm install` to refresh the lockfile.
5. Update `THIRD-PARTY-NOTICES.md` for any new or changed package.
6. Update the `via` lines of `tools/kit-artifacts/licence-exceptions.txt` for every path the licence check reports as new or gone, in the same reviewed change. Each line records a whole path, so an upgrade of a package on it changes the line; a new package or version still needs approval.
7. Run `pnpm check:kit-artifacts`, `pnpm check:kit-licences` and, after a frozen install, `pnpm check:kit-contracts`, then review the whole diff.

A suite in `tools/kit-artifacts/contracts/` is edited only for a behaviour that the release notes of the
new version name, in the same reviewed change as the bump. Files that name versions are pin metadata, not suite
code, and move with the bump: `checksums.txt`, the `overrides`, the specifiers in `tools/kit-artifacts/package.json`
and the lockfile. The record of the framework versions
(`ee/assistant-agent/tool-guard-versions.json`) is written only by the guard's update mode, after the guarded
suites passed, and only when every guarded framework package resolves to one version; never edit it by hand. When a
bump changes a framework resolution, run the update mode (`NBX_UPDATE_TOOL_GUARD=1 pnpm --filter @neburyx/workspace-checks exec vitest run src/tool-guard-versions.test.ts`) and review the record's diff.

## When the registry replaces the folder

Once the libraries are on the public npm registry, the `overrides` and the `vendor/neburyx-kit/`
folder go, the dependencies become ordinary version ranges, the lockfile integrity covers the
download, and `check:kit-artifacts` is retired. The licence check stays.
