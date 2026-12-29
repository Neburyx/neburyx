# Neburyx

Neburyx is a graph investigation workbench that runs on top of the graph database you already have. It is for
analysts who investigate fraud, claims and similar networks. It supports graph databases that
speak Bolt and Cypher, such as Neo4j ([supported graph databases](docs/install.md#supported-graph-databases)).

**Status:** under active development.

**Licence:** Apache-2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).

**Contributing:** read [CONTRIBUTING.md](CONTRIBUTING.md) first; every commit of a pull request carries a DCO sign-off. **Security:** report a vulnerability privately as [SECURITY.md](SECURITY.md) says.

## Start here: which path do I take?

Pick one. You do not need to clone the repository for the first two.

| Path | Who it is for | What it needs | How long |
|---|---|---|---|
| **A. Install on my own graph database** (the default), no clone | An analyst or an administrator who has a graph database that speaks Bolt and Cypher, such as Neo4j, and a read-only login for it | Docker, `curl` and `openssl`; the graph database; **no clone** | A few minutes, most of it the download of the two images, which depends on your connection |
| **B. I have no data yet: try Neburyx on demo data**, no clone | Anyone who wants to see Neburyx on data before pointing it at a graph of their own | The install of path A, and a throwaway Neo4j that the page starts for you with one command; **no clone** | A few minutes on top of path A, most of it the download of the Neo4j image (about 1 GB) |
| **C. Build from source** | A developer, or a team that builds its own image | Docker, `git` and `openssl`; **a clone of the repository** | The image build took about 40 seconds in one measured run, then the same start as path A |

- **Path A:** go to [Install Neburyx on your own graph database](docs/install.md). Path B starts with steps 1 to 4 of the same guide, which need no graph database.
- **Path B:** go to [Try Neburyx on demo data](docs/try-with-demo-data.md). It loads a few hundred synthetic nodes into a throwaway Neo4j with one script, then walks you through them. A bigger demo that starts its own graphs needs a clone: [the demo stack](docs/demo-stack.md).
- **Path C:** go to [Build from source](docs/install.md#build-from-source). The one command to get the files is `git clone https://github.com/Neburyx/neburyx neburyx`.

**What you need.** Docker with Compose, `curl` and `openssl`, and port 8080 free on your machine. Path A also needs the address and a read-only login of your graph database. Path C also needs `git`.

**Words used here.** A *source* is one graph database that Neburyx reads. The *mapping* is the file that says where your graph database is and what the labels and properties of your graph mean; it holds no password. The *gate* is the one checkpoint that every read of your graph database goes through: it checks, limits and records the read. A *domain pack* is a ready-made mapping for one kind of graph, such as banking fraud. An *investigation* is one saved piece of work on one source. [The install guide](docs/install.md#words-used-in-this-guide) says more.

## What it does

- Starts from an entity or a referral and builds a bounded, readable network around it, which you
  expand step by step. Nothing loads until you choose it.
- Explains each link with its source evidence: why the relationship is there and which source records
  support it.
- Stays usable on entities with very many links. Expansion is paged and bounded, and every count says
  whether it is exact, estimated, a lower bound or unknown. A number is never guessed.
- Can, where you switch them on, answer questions in plain words from a folder of intents you control (Ask),
  draft a cited summary of what is in view, and answer in a chat in which every sentence cites the elements
  it rests on. These use your own Anthropic key, are off without one, and never write a query: see
  [the AI features](docs/ai-preview.md). Evidence packs (a signed zip of what an investigation shows) and
  sign-in are also off until you set them up ([evidence packs](docs/evidence-packs.md),
  [sign-in](docs/identity.md)).
- Runs as one container image, set up by one mapping file. Domain words (what an account or a device is
  called in your graph) live in the mapping and in the ready-made [domain packs](domain-packs/README.md),
  never in code.

## What it does not do

- **It does not write to your graph database.** It only reads, and you should give it a read-only login. The one
  exception is opt-in: `neburyx test-source --write-probe` tries a single write in a transaction that is
  always rolled back, to confirm that a login cannot write. Use it only in a test environment, never
  against a source you cannot afford to touch.
- **It does not run a query you typed.**
  No query typed in the app, and no query written by a model, reaches your database.
  Every read is a built-in template or a read-only, parameterised query that you write in the `intents.json` of your Ask
  folder; both run bounded through one gate, and values reach the database only as parameters.
- **It does not sign anyone in unless you turn sign-in on.** By default there is no sign-in; [Set up sign-in](docs/identity.md) turns it on for a fresh install.

## Warning: run it on your own machine only

As shipped, the app has **no sign-in**. The demo and the Community install publish it on `127.0.0.1`,
which only your own machine can reach, and the app cannot see Docker's port mapping, so it cannot warn
you if that changes. **Do not change the published address.** Without a sign-in, do not put the app on a
network or behind a proxy that others can reach. [Set up sign-in](docs/identity.md) says how to turn it
on for a fresh install; the app's port stays on `127.0.0.1` there too, and other machines reach an
isolated test deployment through a TLS proxy only. A signed-in person reads a source only with a grant
for it ([Give people access to sources](docs/grants.md)). With sign-in on, every person sees the values of the properties the
mapping marks as personal data (`pii`) masked; only a person whose grant allows it can turn masking off, and each time is
recorded ([sensitive-properties grant](docs/grants.md#the-sensitive-properties-grant); [what the record lists](docs/audit-events.md)). A role can also have entity types
and relationship types hidden from it, with `hidden_types` rules in the mapping
([restricted types](docs/technical-architecture.md#restricted-types)). Beyond these a role does not limit what data a
person reads in a source they may read.

## Quickstart

Path A in short; [the install guide](docs/install.md#install-without-cloning-the-repository) gives each step with the folder to run it in and what you should see. You need Docker, `curl` and `openssl`, a supported graph database and a read-only login for it. **You do not clone the repository.** The guide has you:

1. download three small files of the release (`compose.yaml`, `initdb/10-roles.sql` and `config/neburyx.yaml`, each from an address pinned to a release tag) into a new folder, with one block of `curl` lines;
2. write a `.env` file with random passwords and the published image `ghcr.io/neburyx/neburyx`, with one command;
3. start it with `docker compose up --wait` and check `http://127.0.0.1:8080/readyz`;
4. add your graph database to the mapping and check it with `test-source`.

Without `curl`, [the page of copies](docs/compose-template.md) holds every file in full, to copy and paste. With no graph database of your own yet, do steps 1 to 3 of this list and go on with [Try Neburyx on demo data](docs/try-with-demo-data.md) instead of step 4. The app has no sign-in as shipped: see the warning above.

## Build from source

Path C. You clone the repository, build the image with `docker build -f deploy/docker/Dockerfile -t neburyx .` from its root and run it from `deploy/compose`: [the install guide](docs/install.md#build-from-source) gives each step with the folder to run it in. To work on the code, see [Development](#development) below and [Run the app locally](docs/run-locally.md).

## Where to go next

- [The user guide](docs/guide/index.md): a task-by-task walk through the app for an analyst, with pictures from the synthetic demo data.
- [Using Neburyx](docs/using-neburyx.md): what you see and can do in the app.
- [Install Neburyx Community](docs/install.md) on your own graph database, with or without a clone ([the files to copy](docs/compose-template.md)), and [switch the AI features on](docs/ai-preview.md) with one Anthropic key.
- [Try Neburyx on demo data](docs/try-with-demo-data.md): a few hundred synthetic nodes in a throwaway Neo4j, and a walk through them. [The demo stack](docs/demo-stack.md) is the bigger demo that needs a clone.
- [Run the app locally](docs/run-locally.md) against your own graph database and Postgres, without Docker.
- [Write a mapping](docs/mapping-guide.md) for your own graph database, and check it with `test-source`.
- [Domain packs](domain-packs/README.md): ready-made mappings, one directory per domain.
- [The Community install](deploy/compose/README.md): the image and a Postgres container, reachable only
  from this machine.
- [The documentation index](docs/README.md).

## Questions and problems

- Questions: [GitHub Discussions](../../discussions).
- To report a problem: [GitHub Issues](../../issues).

## Layout

A selection of the paths, by what they hold. Where a folder has a README, it says what the folder does and how to run it.

| Path | Purpose |
|---|---|
| `apps/web` | Web client |
| `services/api` | Backend API |
| `ee/` | The sign-in, audit, evidence pack and AI modules (Ask, the case summary, the assistant, the agent), in the same image under the same licence (see its README) |
| `packages/contracts` | API contract and generated client types |
| `packages/test-containers` | How tests and tools start a container (retries the port-binding timeout) |
| `packages/test-neo4j` | How the Neo4j tests reach a Neo4j Enterprise server of their own |
| `packages/test-idp` | An OpenID Connect provider with synthetic people for trying single sign-on, on the loopback address only |
| `domain-packs` | Ready-made mapping files, one directory per domain |
| `vendor/neburyx-kit` | The vendored AI and analysis libraries of the [Neburyx Kit](https://github.com/Neburyx/neburyx-kit), as checksummed tarballs (see [Kit artifacts](docs/kit-artifacts.md)) |
| `deploy/docker` | Container image build |
| `deploy/compose` | Community install: image and Postgres, loopback only |
| `deploy/demo` | Demo environment on two synthetic graphs, loopback only |
| `deploy/release` | The release image: its build script, its target and the workflow that runs on a version tag |
| `tools/demo-graph` | Synthetic demo graph generator |
| `tools/dev` | The `pnpm dev` command that runs the app locally |
| `tools/ux` | Browser tests of the web app on a built copy with a small synthetic API |
| `tools/ask-eval` | The Ask evaluation: scores the classifier's intents and entities on the demo packs' questions |
| `tools/ask-safety-suite` | Tests that Ask keeps its safety rules, from the question to the source and every record |
| `tools/summary-suite`, `tools/evidence-suite`, `tools/save-suite`, `tools/identity-suite`, `tools/audit-suite`, `tools/authorization-suite`, `tools/cancellation-suite`, `tools/concurrency-suite` | Suites that test one promise of the product end to end: the AI case summary, evidence packs, saved work, sign-in, the audit trail, who may read what, cancel and timeout, and the read slots and breaker |
| `tools/release-checks`, `tools/driver-check`, `tools/renderer-spike` | Release checks in one command, a by-hand check of the Neo4j driver, and a harness that compares two graph renderers |
| `tools/ci`, `tools/workspace-checks`, `tools/dco-check`, `tools/kit-artifacts`, `tools/fonts`, `tools/test-register` | The scripts the build and CI use: which jobs a change needs, the checks of the workspace, the DCO sign-off, the checksums and licences of the vendored libraries, the fonts, and the checker of the registers that the identity, audit and authorization suites keep |
| `docs/` | Public technical documentation |

This repository contains no internal or private material, and uses synthetic data only.

## Development

Needs Node 24 (see `.nvmrc`) and pnpm, which Corepack provides at the version pinned in
`package.json`.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```

Code is written to [the coding guidelines](docs/coding-guidelines.md).
