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

Everyone sees the properties the mapping marks `pii` masked. `--sensitive` lets an Investigator turn masking off on that source, and an Administrator can do so on any source they are granted. A Viewer never can, whatever their grant holds.

To see the values, the person turns off **Mask sensitive values**. Every reveal is recorded in the audit log before any value is read, and when it cannot be recorded nothing is shown ([Audit events](audit-events.md) says what the `sensitive.access` record lists). The switch is on again after the page is reloaded.

Giving or taking the grant is a change of the person's access, so [what was made under the earlier access](identity.md#limitations) is refused or made again. A thread, an export file, an evidence pack, a checked list or a drafted summary that was made with values is not handed to a person who can no longer see them.

The record kept of each call to an AI model holds what was sent, values included when the person asked with masking off. No page or route shows it, and it is removed with the retention period.

## Hide types from a role

A grant says which sources a person reads. A `hidden_types` rule of the mapping file says which types of a source a role does not see: for the people of that role, those entity types and relationship types are not there ([restricted types](technical-architecture.md#restricted-types)). The key and the message each wrong rule gets are in [the mapping guide](mapping-guide.md#hiding-types-from-a-role).

```yaml
    hidden_types:
      viewer:
        relationships: [HOLDS_ACCOUNT]
```

What the file hides has to be recorded in the application database before a process runs with it. The commands below run in a one-off container, so they work when no API is running.

### Add or change a rule

1. Run a release that knows `hidden_types` in every process, and stop any older one: an older process cannot check a rule.
2. Write `hidden_types` on the source's entry of the mapping file. Do not restart yet.
3. See what the file hides from each role, and whether that is what is recorded. This changes nothing:

```bash
docker compose run --rm --no-deps api type-rules
```

4. Record it. The command prints what each role newly hides and newly sees, and writes one `source.type_rules.record` audit event for each source that changes:

```bash
docker compose run --rm --no-deps api type-rules record
```

From then on a running process that holds other rules for a source serves nothing from that source. A read or an answer that had already passed its check when the command returned still goes through.

5. Restart every process with the new file:

```bash
docker compose up --wait --force-recreate api
```

A change of what is hidden from a role ends what its people made on that source under the earlier rules, also when a rule is taken back: the export files and evidence packs are refused, and trying to download such an export deletes its file. They make them again ([Limitations](identity.md#limitations)). Have them download what they still need before you record.

To go back to an earlier file, do steps 2 to 5 with it. To take a rule back, remove the key, the role or the names (an empty list hides nothing), then do steps 3 to 5.

### A first install whose file already has a rule

Migrate, record, then start. The first command also starts the database:

```bash
docker compose run --rm migrate
```

```bash
docker compose run --rm --no-deps api type-rules record
```

```bash
docker compose up --wait
```

### If a step is forgotten

| Forgotten | What you see |
|---|---|
| `record`, and a process restarts with the new file | It does not start and nothing listens. Each try says that the type rules of the source differ from the recorded ones and names the command. Record, then start |
| `record` and the restart | Nothing has changed: the old rules are in force, and `type-rules` says the file is not what is recorded |
| The restart, after `record` | People with a grant are told the source is unavailable and can try again; nothing of it is read or sent. An Administrator sees the reason and the command beside the source, and the log names the source (`source.type_rules_differ`) |

With the database down, `record` says that nothing was recorded and exits `1`; `type-rules` prints what the file hides, says it cannot compare, and exits `1`.

Run every process with the same mapping file. A process whose file does not have a source refuses a download of that source's export files. It also deletes the file, unless rules are recorded for the source and the person still has a grant on it.

### What a rule does not do

- **A copied value stays visible.** If the source copies a value of a hidden record onto a node that the person sees, they see it there.
- **Your own text is served and sent as written.** This covers the descriptions of types that stay visible, the classification text of the Ask folder and the details of a watchlist. Where an AI feature uses your text, it also goes to the AI provider: Ask and the assistant send the source's `classification.md`; the assistant sends the descriptions and display names of the types that matter to a question, and the names, labels and inputs of the intents of `intents.json` that it offers; the case summary and the assistant send the typology. The details of a watchlist are shown to people and are not sent to the provider. A description, a classification text or a typology that names something hidden from a role is not sent to an AI model for its people, and the API warns of it at start. The match is by word and covers the names and labels of properties that only hidden types have, so a common word can leave out a whole text; the warning names the word. Taking a name out does not catch a rewording, so do not put restricted details in these texts.
- **A sentence a model writes is not searched for hidden names.** The product does not send a model the names of hidden types or of their properties, but a name can reach it in the person's own words or in data they may see, and a model can write one from its general knowledge. Such a sentence is shown like any other.

### What the people of a restricted role lose

On a source that hides something from their role, your own query files of the Ask folder are refused, because what they read cannot be narrowed. These people are also given no precomputed degree property of a node, since it counts hidden relationships.

## Limits

- The grants of a source are kept when the source is taken out of the mapping file, and apply again if it returns.
- There is no console yet: these commands are the only way to change grants, and there is no HTTP route for them.
