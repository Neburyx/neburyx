# Watchlists

An operator can give the API lists of names and identifiers to screen against. This page says where the lists go, how the operator approves one, how to update one, what the API refuses at start and what an investigator sees. The lists are the operator's own files: the API reads them once, at start, and never fetches a list from a network.

## The folder

`NEBURYX_WATCHLISTS_FOLDER` is an absolute path to an existing folder the API can read. Unset (or empty), no list is offered and nothing else changes. A relative path, a folder that does not exist, a path that is not a folder and a folder the API cannot read are refused when the API starts, with one line, `invalid configuration: NEBURYX_WATCHLISTS_FOLDER ` and what is wrong, and exit code 1. The setting is described in `.env.example`.

The folder holds list files and one approval file, `approved-lists.yaml`.

### With Docker Compose

The shipped `deploy/compose/compose.yaml` does not pass `NEBURYX_WATCHLISTS_FOLDER` by name, and the `api` container sees only two folders of the host: the mapping folder `config/` (or the folder `NEBURYX_CONFIG_DIR` names), read-only at `/etc/neburyx`, and the `neburyx-exports` volume at `/data/exports`. So put the lists in a folder under `config/`, for example `config/watchlists/`, and add the line `NEBURYX_WATCHLISTS_FOLDER=/etc/neburyx/watchlists` to `source.env` next to `compose.yaml` (mode 0600, never committed; the `api` and `migrate` services read it). The path is the one inside the container. The API runs as the user `node` (uid 1000) in the container, so the folder must be readable and searchable by that user, and every file in it readable: on Linux a file that another user made with mode 0600 cannot be read by uid 1000, so give it to that user (`sudo chown 1000 <file>`) or make it readable to others. Then run `docker compose up --wait --force-recreate api` from `deploy/compose` to recreate the application with the new setting.

## A list file

A list file is one JSON file in the shape of the screening library `@neburyx-kit/screening` of the [Neburyx Kit](https://github.com/Neburyx/neburyx-kit): a `listId`, a `version`, a `provenance` (`source` text and an optional `publishedAt` date as `YYYY-MM-DD`) and `entries`, each with an `entryId`, one to 20 `names`, up to 20 `identifiers` (a `kind` and a `value`) and an optional `category`. The library's README is the definition of the shape and its limits: at most 100000 entries in a list, a name or identifier value of at most 256 characters. A list over a limit is refused, never cut short.

An invented example:

```json
{
  "listId": "example-list",
  "version": "2026-01",
  "provenance": { "source": "An invented list for this page", "publishedAt": "2026-01-15" },
  "entries": [
    { "entryId": "e1", "names": ["Kelvarin Doswick"], "identifiers": [{ "kind": "serial", "value": "QX-48151623" }] }
  ]
}
```

## The approval file

A list is used only when the approval file names it. The file is the operator's own act: nothing is approved by the product, a model or a person using it. A list file with no entry is never read and never offered; the start-up log says how many files in the folder were ignored. A folder with no `approved-lists.yaml` offers no list, and every file in it is ignored. The approval file and the list files must be regular files: a link is refused, never followed.

```yaml
lists:
  - file: example-list.json
    sha256: <the SHA-256 of your own file, 64 lowercase hex characters>
```

Each entry gives the name of a file in the folder (no path, no `..`) and the SHA-256 of that file as 64 lowercase hex characters. Make the checksum with `shasum -a 256 example-list.json` (or `sha256sum example-list.json`).

| Limit | Value |
|---|---|
| One list file | 64 MiB (a list of 100000 invented entries measured 11 MB) |
| The approval file | 64 KiB |
| Lists named in the approval file | 16 |

A file over its limit is refused by its name before it is read. Memory is not capped by these limits: the API holds every approved list in memory, and one list of 100000 invented entries measured about 340 MB resident while it loaded, so give the API memory for the lists you approve, and approve only the lists you use.

## Updating a list

1. Replace the list file with the new version.
2. Set the new SHA-256 in `approved-lists.yaml`.
3. Restart the API.

The folder is read once at start. A file that changes while the API runs changes nothing until the next start, and nothing reloads or polls. After the restart the API offers the new version of the list ID and the old version is not used. If the approval file names the new checksum but the file is still the old one (or the other way round), the API does not start: a half-done update is never used. A list that the approval file no longer names is no longer offered.

## What is refused at start

An approved list that is invalid stops the API from starting, with one plain line that names the file and the reason, and never a name or identifier from the list. A list that was silently dropped would read as no match later, so it is refused instead. The line starts `invalid watchlists:` and then says in a sentence which file is refused and why (for a file the library refuses, the library's reason and the place in the file are in the sentence); a problem with the folder setting itself is reported as `invalid configuration: NEBURYX_WATCHLISTS_FOLDER …`. The causes are:

| Cause | Meaning |
|---|---|
| `invalid-shape`, `too-many-entries`, `too-many-values`, `value-too-long` | The library refuses the file (the place in the file follows the reason) |
| `duplicate-entry`, `empty-normalized-value` | An entry ID is repeated, or a name or identifier has no letter or digit |
| `checksum-mismatch` | The file does not match the SHA-256 in the approval file |
| `file-missing`, `file-unreadable`, `file-too-large` | The approval file names a file that is not in the folder (a link is not followed), that the API cannot read, or that is over its limit |
| `duplicate-list-id` | Two approved files hold one list ID |
| `invalid-approval`, `invalid-file-name`, `duplicate-approval`, `too-many-lists` | The approval file is not valid YAML or has a wrong entry, names a file with a path, repeats a file, or names more lists than the maximum |

## Where the lists are used

The approved lists are what the assistant screens against. In a turn of the assistant (see [AI preview](ai-preview.md#the-assistant)), the model is offered the screening step only where the assistant is on (it needs an AI provider key), the turn is in an investigation, at least one list is approved, and the source's mapping has `screening` roles that say which properties of an entity type carry a name or an identifier ([Screening roles](mapping-guide.md#screening-roles)). The assistant's settings `NEBURYX_ASSISTANT_SCREENING_COMPARISONS` and `NEBURYX_ASSISTANT_SCREENING_MATCHES` bound one screening. A finished screening is answered by `GET /v1/investigations/{id}/screenings/{screeningId}` to the person who ran it ([AI preview](ai-preview.md) describes the answer). Without the assistant no part of the product screens against the lists; `GET /v1/watchlists` below only describes them.

## What an investigator sees

`GET /v1/watchlists` returns, for each approved list, its list ID, version, provenance (`source` and `publishedAt`), the SHA-256 of its file and its entry count, labelled `exact`. It never returns an entry, a name or an identifier. With no list approved it returns an empty list.
