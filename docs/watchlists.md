# Watchlists

An operator can give the API lists of names and identifiers to screen against. This page says where the lists go, how the operator approves one, how to update one, what the API refuses at start and what an investigator sees. The lists are the operator's own files: the API reads them once, at start, and never fetches a list from a network.

## The folder

`NEBURYX_WATCHLISTS_FOLDER` is an absolute path to an existing folder the API can read. Unset (or empty), no list is offered and nothing else changes. A relative path, a folder that does not exist, a path that is not a folder and a folder the API cannot read are refused when the API starts, with one line, `invalid configuration: NEBURYX_WATCHLISTS_FOLDER ` and what is wrong, and exit code 1. The setting is described in `.env.example`.

The folder holds list files and one approval file, `approved-lists.yaml`.

## A list file

A list file is one JSON file in the shape of the screening library `@neburyx-kit/screening`: a `listId`, a `version`, a `provenance` (`source` text and an optional `publishedAt` date as `YYYY-MM-DD`) and `entries`, each with an `entryId`, one to 20 `names`, up to 20 `identifiers` (a `kind` and a `value`) and an optional `category`. The library's README is the definition of the shape and its limits: at most 100000 entries in a list, a name or identifier value of at most 256 characters. A list over a limit is refused, never cut short.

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

An approved list that is invalid stops the API from starting, with one plain line that names the file and the reason, and never a name or identifier from the list. A list that was silently dropped would read as no match later, so it is refused instead. The line starts `invalid watchlists:` and the reason is one of:

| Reason | Meaning |
|---|---|
| `invalid-shape`, `too-many-entries`, `too-many-values`, `value-too-long` | The library refuses the file (the place in the file follows the reason) |
| `duplicate-entry`, `empty-normalized-value` | An entry ID is repeated, or a name or identifier has no letter or digit |
| `checksum-mismatch` | The file does not match the SHA-256 in the approval file |
| `file-missing`, `file-unreadable`, `file-too-large` | The approval file names a file that is not in the folder (a link is not followed), that the API cannot read, or that is over its limit |
| `duplicate-list-id` | Two approved files hold one list ID |
| `invalid-approval`, `invalid-file-name`, `duplicate-approval`, `too-many-lists` | The approval file is not valid YAML or has a wrong entry, names a file with a path, repeats a file, or names more lists than the maximum |

## What an investigator sees

`GET /v1/watchlists` returns, for each approved list, its list ID, version, provenance (`source` and `publishedAt`), the SHA-256 of its file and its entry count, labelled `exact`. It never returns an entry, a name or an identifier. With no list approved it returns an empty list.
