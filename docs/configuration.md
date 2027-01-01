# Configuration

The mapping file (the file `NEBURYX_CONFIG` names) holds the sources, their mappings and a few settings that belong to the deployment. This page lists the deployment settings. The sources and their mappings are described in [the domain packs](../domain-packs/README.md).

A setting that is out of range, of the wrong type or not known is refused when the API starts: the message names the key (for example `retention.deleted_investigations_days`), the API does not start and the exit code is 1.

## Sign-in

[Set up sign-in](identity.md) walks through turning on user-based sign-in. Where `auth.mode` is set, `server.public_url` must be set too; the keys of `server` and `auth.session` are in [the mapping guide](mapping-guide.md). The application accepts a request for sign-in, or for a person, in these arrangements only:

| Public address | How requests reach the application |
|---|---|
| `https` | Through a reverse proxy that ends TLS, is listed in `server.trusted_proxies` and sets `X-Forwarded-Proto: https` (the application itself does not serve TLS) |
| `http` on `localhost`, `127.0.0.1` or `[::1]` | With that `Host`. Outside a container the application listens on a loopback address; inside one, publish the port on loopback only |

Give the public address a host name of its own: browsers do not separate cookies by port, so another service on the same name shares its trust. Loopback `http` assumes that every program on the machine is trusted.

With `auth.mode: user_based`, `auth.totp_key_env` names the environment variable that holds the key of the authenticator secrets: 32 random bytes in base64, as `openssl rand -base64 32` prints. The application does not start without it. Keep it with your other secrets and keep a copy: with another key, no stored authenticator can be read.

Sign-ins in progress are held in the application's memory: run one API process where `auth.mode` is set, and expect a restart to end a sign-in that was half done.

### Failed and repeated sign-ins

An account is locked for 15 minutes after 10 failed attempts since its last sign-in, password change or lock. A wrong password is a failure, and so is a wrong code after a right password. A wrong current password or code on a password change by a signed-in person counts the same way, and a locked account cannot change its password. A locked account answers like any other wrong sign-in, so a locked person is told nothing; the lock is logged with the account's ID, recorded as `auth.lockout`, stays across a restart and ends by itself.

Separately, password attempts are limited in any 60 seconds: 5 for one sign-in name, 5 from one client address and 300 altogether. An IPv6 client is counted by its /64 network. Starting a single sign-on sign-in is limited the same way, from one client address and altogether, with the same numbers; it names nobody, so there is no limit by name. Behind a proxy, set `server.trusted_proxies`, or everyone is counted as the proxy's one address. Refused attempts write no audit event; the log says how many there were, at most once a minute. These counts are held in the application's memory and start again with it.

The numbers are `auth.lockout` and `auth.sign_in_limits` in [the mapping guide](mapping-guide.md). A new installation needs no change.

### The break-glass account

With `auth.mode: sso`, one local Administrator account can be kept for when the identity provider is down. It needs `auth.totp_key_env`, as above, and it is made from an interactive terminal, since the command asks for a password and shows the authenticator key once:

```
neburyx admin break-glass create
```

It signs in at `/signin/local` after `server.public_url`, a page that nothing in the application links to; [the identity guide](identity.md#sign-in-with-it) describes it. No other local account can sign in with single sign-on.

The account is never locked, so that guessing cannot lock it. Instead one password attempt in 10 seconds is admitted from a client address (the `sign_in_limits.total` limit still applies), and one password change in 10 seconds. `auth.break_glass.allowed_cidrs` closes its sign-in to every other address. A request whose address cannot be told is refused, so behind a proxy set `server.trusted_proxies`. Five failures within 15 minutes write one `identity.break_glass_alert` warning to the log and one `auth.break_glass.alert` audit event: have your log monitoring tell someone. Every sign-in is recorded as `auth.break_glass.signin` with the client address.

`neburyx admin break-glass create --replace` gives the account a new password and authenticator and ends its sessions. `neburyx admin break-glass unlock` makes a running server forget the break-glass attempts it has slowed and the failures it has counted toward the alert; the `sign_in_limits.total` limit on everybody stays.

### Invite a person

In user-based mode the first accounts are made with invites, issued on the host by someone who can run commands there:

```bash
neburyx admin invite --role administrator --name "Jordan Example" jordan.example
```

In a container, run `node entrypoint.mjs admin invite ...` in the `api` service. The command needs the settings the application starts with (`NEBURYX_CONFIG`, `DATABASE_URL` and the key variable), after the application has started once. It prints a link that works once, for 24 hours. Whoever holds the link can set up the account, so send it to the person on a channel you trust. The sign-in name is 3 to 64 of the letters `a` to `z`, digits and `. _ @ -`; capitals are accepted and stored as small letters.

### Recover an account

A recovery link is for a person who lost one of their two factors. Issuing a link signs the person out everywhere, lifts a lockout and ends any earlier recovery link of the account, even if the link is never used. In user-based mode an Administrator issues it for another account on the Users page; from the host:

```bash
neburyx admin recovery-link --reset password jordan.example
```

`--reset authenticator` is for a lost authenticator. The link works once, for 72 hours. Whoever holds it still needs the other factor, so send it to the person on a channel you trust. The break-glass account is not recovered this way.

The link opens a page where the person chooses a new password, with a code from their authenticator, or sets up a new authenticator, with their password. Nobody is signed in by it: the person signs in afterwards as usual.

### Disable and enable an account

Where `auth.mode` is set, a person is shut out, or let back in, from the host; in user-based mode an Administrator can also do it on the Users page:

```bash
neburyx admin disable jordan.example
```

```bash
neburyx admin enable jordan.example
```

A local account is named by its sign-in name, any account by `--id <account id>`, and an SSO account by `--email <address>`. A sign-in name means the active account that has it where there is one. Where none has it, `disable` revokes the open invite of the name, if there is one. Where several accounts match otherwise, the command lists their IDs and changes nothing. Disabling ends every session of the person and any recovery link of the account, and revokes an open invite of the sign-in name, even where no account was made yet. It also revokes every open invite and recovery link that the person issued themselves. It keeps everything the person saved. Enabling gives back the same account, not the sessions. The last active Administrator cannot be disabled, and the break-glass account counts as one; neither command acts on it. Both commands exit 0 when done, 1 when refused and 2 for wrong arguments. If the database does not confirm the change, the command says so and exits 1; run it again to find out.

## Rules that hide types

`hidden_types`, on a source of the mapping file, hides entity types and relationship types of that source from a role: `administrator`, `investigator` or `viewer`, each with `entities` and `relationships` lists. It needs `auth.mode`. [The mapping guide](mapping-guide.md#hiding-types-from-a-role) shows the key; [Hide types from a role](grants.md#hide-types-from-a-role) gives the steps: a rule is recorded with `neburyx type-rules record` before a process starts with it.

A wrong rule stops the start with one of these:

| Message | What is wrong |
|---|---|
| `is not a role: use administrator, investigator or viewer` | The key names a role that does not exist |
| `is not a key of a rule: use entities or relationships` | A role holds another key |
| `must be a map of roles` | `hidden_types` is not a map, or is left empty |
| `must be a map with entities or relationships` | A role is not a map |
| `must be a list of type names` | `entities` or `relationships` is not a list of names |
| `names a type this source's mapping does not declare` | A name is not a `type` of this source |
| `is listed twice` | A name is in one list twice |
| `leaves this role no entity type to see (a type that shares a label with a hidden one is hidden too); revoke the grant instead` | The rule hides every entity type from a role |
| `needs a sign-in mode: set auth.mode, or remove the rule` | A rule in a file with no `auth.mode` |
| `invalid configuration: the loaded policy cannot enforce hidden_types` | What runs cannot enforce a rule |
| `the type rules of source <id> differ from the recorded ones: run neburyx type-rules to compare, then neburyx type-rules record and start every process with this file, or start with the file that is recorded` | The file's rules are not the recorded ones |
| `the mapping file has type rules and the database schema is behind this version: run neburyx migrate first` | `migrate` has not run on this database. Run it, then record the rules. [Upgrade](install.md#upgrade) covers a start with no rule in the file |

The first nine are faults of the file: each names the file, the key, the source and the line, and no value of your data.

## Signed deep links

`links.secret_env` names the environment variable that holds the secret another system signs deep links with: 32 random bytes or more in base64. `links.require_signature: true` refuses a link with no signature; it is `false` when left out. The block is allowed only where `auth.mode` is set. See [Signed deep links](signed-links.md).

## Database, readiness, cursors and audit

These settings are environment variables of the API. Each is optional.

| Variable | Default | What it does |
|---|---|---|
| `NEBURYX_CURSOR_KEY` | one made for the process | The key that signs page cursors and the Ask Continue tokens, as base64 text of at least 32 random bytes (`openssl rand -base64 32`). With no key the API makes one of its own and warns at start: a cursor does not survive a restart and is not valid across API copies. It also keys the hashes the audit keeps of an outside lookup's payload and of the identities `source rebind` moved ([audit-events.md](audit-events.md)), which without it compare only within one run. A text that is not that is refused at start. |
| `NEBURYX_DATABASE_CONNECT_TIMEOUT_MS` | 10000 (1000 to 120000) | The longest the API, or `neburyx migrate`, waits to open one connection to the application database, the name lookup included. A longer wait stops the start and says the lookup or the connection took too long. |
| `NEBURYX_READINESS_LIMIT_MS` | 2000 (500 to 60000) | How long `GET /readyz` may take for its check of the database. |
| `NEBURYX_AUDIT_SINKS`, `NEBURYX_AUDIT_QUEUE_SIZE`, `NEBURYX_AUDIT_RETRY_LIMIT`, `NEBURYX_AUDIT_RETRY_WAIT_MS`, `NEBURYX_AUDIT_BATCH_WAIT_MS`, `NEBURYX_AUDIT_BATCH_ROWS`, `NEBURYX_AUDIT_WRITE_TIMEOUT_MS` | see the table | Where audit events go and how a write is retried, grouped and bounded: [the audit settings](audit-events.md#settings). |
| `NEBURYX_AUDIT_RETENTION_DAYS` | `365` | How many days of 24 hours a month of the audit trail is kept after it ends, and a pattern history row after it is written: a whole number from 90 to 2147483647. Any other value stops the start. Set and not empty, it is in force whatever is saved in the settings; left out, a saved value applies, and then 365. A value saved earlier comes back into force when the variable is removed. Months of the audit trail are removed only where a sign-in mode (`auth.mode`) is set; without one no month is ever removed. Pattern history is removed in every installation. See [retention](audit-storage.md#retention). |
| `NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES`, `NEBURYX_AUDIT_SIGNED_FROM` | unset | Only where a signing key is configured: the public keys that signed audit seals before it, and the first day on which every seal was signed. See [signatures and retention](audit-storage.md#retention). |

A value that is not a whole number of milliseconds in its range is refused when the API starts, and the message names the setting.

## Dev reload

`NEBURYX_DEV=1` makes the API read the mapping file (`NEBURYX_CONFIG`) again when it is saved, so a change shows in the running app with no restart; unset (the default) reads the file once, at start. Any other value is refused when the API starts. It is for development: no shipped file sets it, and it is not for production. The mapping guide describes what a save does and what is refused.

## Watchlists

`NEBURYX_WATCHLISTS_FOLDER` names the folder of the lists the operator approves for screening. It is read once, at start, and an invalid approved list stops the API. The folder, the approval file, the checksum, the limits and the update steps are on [the watchlists page](watchlists.md).

## External lookup

`NEBURYX_LOOKUP_CONFIG` names the file of outside destinations the operator authorizes for lookups. It is read once, at start, and a fault in it stops the API. Unset, nothing can be sent outside. The format, the address policy, the limits and the wire protocol are on [the external lookup page](external-lookup.md).

## Retention

How long deleted things are kept. The block is optional, and so is each key in it.

```yaml
# retention:
  # deleted_investigations_days: 30
  # exports_days: 7
  # evidence_packs_days: 730   # no default: left out, evidence packs are kept for ever
```

| Key | Default | Range | What it sets |
|---|---|---|---|
| `retention.deleted_investigations_days` | 30 | 1 to 365 | How many days after a person deletes an investigation it can still be restored. The investigation leaves the ordinary lists at once and is listed under Deleted. When the days have passed it can no longer be restored, whether or not the daily clean-up has run, and the clean-up removes it with its draft and its named views. A saved pattern a person deletes is kept the same number of days before the clean-up removes it, though nobody can restore it. Set here, it decides; left out, an Administrator can set it on **AI and privacy**. |
| `retention.exports_days` | 7 | 1 to 365 | How many days a file made by an export is kept, an export of the audit log included. Set here, it decides; left out, an Administrator can set it on **AI and privacy**. |
| `retention.evidence_packs_days` | none (kept for ever) | 1 to 36500 | How many days a stored evidence pack is kept. Left out, no pack is ever removed. Set, a daily task removes each pack created longer ago than that, after writing an `evidence.pack.purge` audit event for it in the same transaction; a pack inside the period stays, and a pack whose record and file do not match is left. The upper bound is a sanity cap, not a recommendation. The task needs a database login for the application that is neither the table owner nor a member of the owner role (the usual split between the migration login and the application login); with one login for both, no pack is removed and, when the evidence feature is loaded, the start logs one warning. |

Changing a retention setting does not change any source, so saved work is not reported as made under another mapping. A key of the file decides its value and the console cannot change it. A change to the file applies after the API restarts, and a value saved in the console applies to what is made or deleted from then on; an investigation or saved pattern that was already deleted keeps the purge date it was given. While a saved value cannot be read and the file sets no key, an export or a delete is refused with `RETENTION_UNAVAILABLE`.

A named view that a person deletes is not restorable. It is left out of every list and every count, and it is removed when its investigation is.
