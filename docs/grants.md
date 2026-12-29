# Give people access to sources

When a sign-in mode is set (`auth.mode`, see [Set up sign-in](identity.md)), a person reads a source only if they hold a **grant** for it. A grant is a row that names one person and one source. A role says what a person may do; a grant says where. A grant never widens a role: a Viewer with a grant is still a Viewer.

- **Every role needs a grant.** An Administrator reads a source only with a grant for it, like everyone else.
- **A source with no grant answers as a source that does not exist.** The person gets the same answer as for a source that is not in the mapping file, so nothing tells them what exists.
- **A change applies to the next request.** Nothing restarts and no one signs in again.
- **For an Administrator a grant also covers other people's work.** With it they can list and open, read-only, the investigations anyone made on that source, and each such read is recorded ([the Administrator's view](technical-architecture.md#the-administrators-view)).
- **A person sees only what they are granted.** The list of sources, the sources named by `GET /v1/me`, a source's description and its templates answer for granted sources only. A person with a role who can read none of the sources in the mapping file when the page loads sees a page headed **Signed in · no source access**, with their name, their role and **Sign out**; a grant kept for a source that is no longer in the file does not count. After a grant, a reload shows the application.
- **With no sign-in mode, nothing changes.** There is one local person, who reads every source. These commands refuse.

## Before you start

- An install that already runs with a sign-in mode and has no grants reads nothing until you give some. Grant yourself access first.
- A source is named by its `id` in the mapping file. The API writes each source to its database when it starts, so start it once after naming a source; the commands refuse an id they do not know, and a source that was taken out of the mapping file.
- A person is named by sign-in name (a local account, in user-based mode) or by id. A person who signs in with single sign-on has no sign-in name and exists only after their first sign-in; name them by id. `neburyx grants` lists every active person with their id.

## Give, take back and list

The commands work on the installation, like the commands in [Set up sign-in](identity.md#manage-accounts). From the Compose install:

```bash
docker compose run --rm --no-deps api grant jordan.example demo-source
docker compose run --rm --no-deps api revoke jordan.example demo-source
docker compose run --rm --no-deps api grants
```

| Command | What it does |
|---|---|
| `grant [--sensitive] <person> <source>` | Gives the person access to the source. Giving a grant that is already held changes nothing. The sensitive-properties grant is set to what you give: `--sensitive` gives it, and a `grant` of the same person and source without `--sensitive` takes a held one away (the command says which it did) |
| `revoke <person> <source>` | Takes the grant back, also from a person who is disabled. A grant that is not held is refused |
| `grants [<person>]` | Lists every active person with their role and their grants, or one person, disabled or not (a disabled person is marked). It changes nothing |

`grant` and `revoke` exit `0` when done, `1` with one sentence when they refuse (an unknown person, a disabled person for `grant`, an unknown or removed source, a grant that is not held) and `2` with the usage line for a wrong argument. A person with no role can be given a grant; they read nothing until a role is mapped to them.

Each change is one audit event, `admin.grants.update`, written in the same database transaction as the change. The event says what was done (`granted`, `revoked`, `sensitive-on` or `sensitive-off`) and whether the sensitive-properties grant is held after it, and the version of the person's grants after it, so the history of a person's access can be rebuilt from the events. If the event cannot be written, nothing is changed and the command fails. No command prints a password, a key or a token.

## The sensitive-properties grant

`--sensitive` is stored, and listed by `grants`. It does not yet reveal anything: sensitive properties stay masked. Giving or taking it is still a change of the person's access, so [what was made under the earlier access](identity.md#limitations) is refused or made again.

## Limits

- The grants of a source are kept when the source is taken out of the mapping file, and apply again if it returns.
- There is no console yet: these commands are the only way to change grants, and there is no HTTP route for them.
