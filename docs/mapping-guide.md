# Mapping guide

A **mapping** tells Neburyx what your graph means: which labels are entity types, which relationship types connect them, which property identifies each record, and which properties may be searched, filtered, shown or masked. This guide takes you from an empty file to a mapping that passes `test-source`.

Every YAML example in this guide is a complete mapping file, and a test loads each one with the product's own loader, so the examples stay true.

## What a mapping is

- A mapping is one YAML file. It holds a list of **sources**. A source is one graph database. A [domain pack](../domain-packs/README.md) holds one source per file; investigations never combine sources.
- Neburyx reads **only the properties the mapping names**. The mapping is also the projection list: a property that is not mapped is never read and never shown.
- The file holds names, not queries. Neburyx reads the database through its built-in templates and through the read-only, parameterized queries the operator writes in the `intents.json` of the [Ask folder](ai-preview.md#the-ask-folder); both run through the gate, with values only as parameters. No query typed in the app and no query written by a model reaches the database.
- The path of the file is given by the environment variable `NEBURYX_CONFIG`. The credentials are named by environment variable (`auth`), never written in the file.
- Give Neburyx a login that can only read. `test-source` (below) checks it. The test needs the application's audit store too: every read of a source is stored in the audit log before it is answered, so `test-source` stops with a failure when the store cannot take a write.

## A minimal mapping

Only an entity type's `type`, `label` and `stable_id` are required. Everything else has a default.

```yaml
sources:
  - id: my-graph
    uri: "neo4j+s://graph.example.test:7687"
    database: neo4j
    auth: { kind: basic, username_env: GRAPH_USER, password_env: GRAPH_PASSWORD }
    entities:
      - type: customer
        label: Customer
        stable_id: customerId
```

- `type` is the name Neburyx uses for the entity type; `label` is the label the nodes carry in your graph.
- `stable_id` is the property that identifies a record, and it must be unique (see [the mapping checks](#the-mapping-checks)).
- `uri` has the scheme `neo4j`, `neo4j+s`, `neo4j+ssc`, `bolt`, `bolt+s` or `bolt+ssc`, a host, and no credentials in it.
- `id` is the name you give the source. Letters, digits, dots, underscores and hyphens; at most 64 characters.

A mapping may name a relationship type between two entity types:

```yaml
sources:
  - id: my-graph
    uri: "neo4j+s://graph.example.test:7687"
    database: neo4j
    auth: { kind: basic, username_env: GRAPH_USER, password_env: GRAPH_PASSWORD }
    entities:
      - type: customer
        label: Customer
        stable_id: customerId
      - type: account
        label: Account
        stable_id: accountId
    relationships:
      - type: HOLDS_ACCOUNT
        from: customer
        to: account
```

## What YAML is accepted

A mapping file is a strict subset of YAML 1.2: block or flow mappings, sequences and scalars; plain, single-quoted and double-quoted strings; and comments. The product refuses everything else, with the line and column and never the value: any `%YAML` directive other than 1.2, any `%TAG` directive, explicit tags of any kind (`!!str` included), anchors, aliases, merge keys, keys that are not plain text, block scalars (`|` and `>`), more than one document, duplicate keys, and any parser error or warning.

An anchor, for example, is refused:

```yaml invalid
sources:
  - id: my-graph
    uri: "neo4j+s://graph.example.test:7687"
    database: neo4j
    auth: { kind: basic, username_env: GRAPH_USER, password_env: GRAPH_PASSWORD }
    entities:
      - type: customer
        label: Customer
        stable_id: customerId
    style_rules: [&anchor 1]
```

The message, as the product prints it:

<!-- message: anchor -->
```text
(line 10, column 27): uses an anchor, which a mapping does not allow
```

A message names the problem and, when the loader has them, its path in the file and the identifiers involved, followed by the line and column in brackets: `<path> (<context>) (line N, column M): <reason>`. A refusal by the YAML rules has only the position. A message never repeats a `uri`, `auth` or `link` value. At most ten problems are listed, then "and N more".

## The keys

Each table lists every key the product accepts at that level. "Required" means the file is refused without it. The depth for a few keys is in the [domain packs page](../domain-packs/README.md).

### The file

<!-- keys: file -->
| Key | Required | What it does |
|---|---|---|
| `sources` | yes | The list of sources. The product reads every source in the file |
| `retention` | no | How long deleted investigations, export files and evidence packs are kept. It belongs to the deployment, not to a source |
| `ai` | no | The older switch of the AI preview: together with `NEBURYX_PROFILE=enterprise` it loads the AI code and makes `GET /v1/me` report the edition `enterprise`; the AI features do not need it |
| `auth` | no | How a person is identified. It belongs to the deployment, not to a source |
| `server` | no | The address browsers use and the proxies in front of the application. Read only with a sign-in mode set |
| `links` | no | [Signed deep links](signed-links.md). Allowed only with a sign-in mode set |

### Retention

The `retention` block is optional, and so is each key in it. Each of the first two is a whole number of days from 1 to 365; `evidence_packs_days` is a whole number of days from 1 to 36500 (a sanity cap of about a hundred years, not a recommendation). A change to any of them applies after the API restarts. The settings are described in [configuration](configuration.md#retention).

<!-- keys: retention -->
| Key | Required | What it does |
|---|---|---|
| `deleted_investigations_days` | no | How many days after a person deletes an investigation it can still be restored. The default is 30; a value saved on **AI and privacy** is used while the key is left out |
| `exports_days` | no | How many days a file made by an export is kept. The default is 7; a value saved on **AI and privacy** is used while the key is left out |
| `evidence_packs_days` | no | How many days a stored evidence pack is kept before a daily task removes it. There is no default: left out, packs are kept for ever |

### The ai section

The `ai` block is optional and holds one key. It belongs to the deployment, not to a source. The AI features (Ask, the AI case summary, the assistant) start wherever an AI provider key is set and do not need this block; `preview: true` together with the environment variable `NEBURYX_PROFILE=enterprise` is the older switch, which still decides the edition `GET /v1/me` reports and loads the AI code, and changes nothing in the audit; the server refuses to start when only one of the two is set.

<!-- keys: ai -->
| Key | Required | What it does |
|---|---|---|
| `preview` | no | `true` is the older switch of the AI preview, together with `NEBURYX_PROFILE=enterprise` |

Everything else about Ask (the provider, the model, the key, the limits, prompt caching and the folder of intents) is set in the environment, not in the mapping file. A mapping file that still has one of the old keys (`provider`, `model`, `key`, `effort`, `timeout_ms`, `max_retries`, `max_tokens`, `cache`) is refused at start, and the message names the variable that replaces it. The variables, the folder and the upgrade are in [Switch the AI features on](ai-preview.md).

### The auth section

The top-level `auth` block says how a person is identified. It is not the `auth` of a source (`sources[].auth`), which names the login Neburyx uses to read that graph database. Without the block, or without its `mode`, there is no sign-in: everyone who reaches the application acts as one local user. With `user_based`, people sign in with accounts Neburyx keeps ([Set up sign-in](identity.md)). With `sso` people sign in at an OpenID Connect provider and get a role from its groups ([Single sign-on](identity.md#single-sign-on)). With a mode set `server.public_url` is required.

<!-- keys: sign-in -->
| Key | Required | What it does |
|---|---|---|
| `mode` | no | `user_based` for accounts kept in Neburyx, or `sso` for the organization's identity provider |
| `organization` | no | The organization's name, 1 to 300 characters. It is shown to visitors who have not signed in, so do not put anything private in it |
| `totp_key_env` | no | The name of the environment variable that holds the key of the authenticator secrets. `user_based` does not start without it; see [configuration](configuration.md#sign-in) |
| `session` | no | How long a sign-in lasts: `idle_minutes` (5 to 720, 30 by default) and `absolute_hours` (up to 168, 12 by default, never shorter than the idle limit) |
| `lockout` | no | When an account is locked after failed passwords or codes: `attempts` (3 to 100, 10 by default) and `minutes` (1 to 1440, 15 by default); see [configuration](configuration.md#failed-and-repeated-sign-ins) |
| `break_glass` | no | With `mode: sso` only. `allowed_cidrs` lists the addresses and ranges the [break-glass sign-in](configuration.md#the-break-glass-account) is open to; an empty list is refused |
| `sign_in_limits` | no | Attempts admitted in any 60 seconds: `per_name` (1 to 100, 5 by default), `per_address` (1 to 1000, 5 by default) and `total` (10 to 10000, 300 by default) |
| `sso` | no | The identity provider. Required with `mode: sso` and refused with any other mode |

<!-- keys: sso -->
| Key | Required | What it does |
|---|---|---|
| `issuer` | yes | The provider's issuer address, written exactly as the provider names itself (a final `/` counts): `https`, or `http` on this machine only, with no user name, password, query or fragment |
| `client_id` | yes | The client ID the provider gave this installation |
| `client_secret_env` | yes | The name of the environment variable that holds the client secret. The secret itself never goes in this file |
| `scopes` | no | A list of up to 20 further scopes to ask the provider for, such as one that releases groups. `openid profile email` are always asked for |
| `groups_claim` | no | The claim of the ID token that lists a person's groups; `groups` when not given. A standard claim about the person or the token, such as `email` or `sub`, is not accepted |
| `roles` | no | The provider's groups that give each role: the keys `administrator`, `investigator` and `viewer`, each a list of group names. See below |

```yaml
auth:
  mode: sso
  sso:
    issuer: "https://id.example.com"
    client_id: neburyx
    client_secret_env: NEBURYX_OIDC_CLIENT_SECRET
server:
  public_url: "https://neburyx.example.com"
sources: []
```

A person's role comes from the groups their provider puts in the ID token's `groups` claim, or in the claim `groups_claim` names, and from nowhere else; it is set again at every sign-in. A configured name matches a group exactly, letter case and spaces included. A person in groups of several roles gets the highest, administrator above investigator above viewer. A person in no configured group has no role: they can sign in and sign out, and nothing else. The provider must be set up to put the groups in the ID token, and may need a scope for it (`scopes`).

Each role takes up to 100 group names of 1 to 255 characters. The claim is read as a list of names, and one name as text counts as a list of one. It cannot be read when it is anything else, lists more than 1,000 entries, holds a name of more than 255 characters, an empty one, or one with a NUL or half a character, or the token says the provider left the list out or cut it (`_claim_names`, or `hasgroups`): the person then has no role, loses one they had, and a warning in the log (`identity.groups_unreadable`) names the claim and none of what it holds, with `cause` `left-out` when the provider left the list out of the token or cut it, and `invalid` otherwise. A token with no such claim gives no role.

At every sign-in the same list makes the person's teams: one for each group it names, whether or not the group gives a role, and the person leaves the teams of groups it no longer names. A token with no claim, or an empty list, takes the person out of all of them; a claim that cannot be read leaves their teams as they were. A team gives no access. The record of what changed holds counts alone, never a group name.

The server starts with a warning when no group is mapped to any role.

```yaml
auth:
  mode: sso
  sso:
    issuer: "https://id.example.com"
    client_id: neburyx
    client_secret_env: NEBURYX_OIDC_CLIENT_SECRET
    roles:
      administrator: [platform-owners]
      investigator: [case-team, review-team]
      viewer: [auditors]
server:
  public_url: "https://neburyx.example.com"
sources: []
```

At the provider, register `<public URL>/v1/auth/oidc/callback` as the redirect address, where `<public URL>` is the origin of `server.public_url`, the address people open the installation at: the scheme, the host name in small letters, and the port only where it is not the default, with no `/` after it. The server does not start when the variable is unset or empty. It does not call the provider at start, so a provider that is down does not stop it.

Also register `<public URL>/signin` as the sign-out return address (the post-logout redirect address). Signing out ends the session here first and then sends the browser to the provider's end-session address, which returns to that page. No ID token is sent, so a provider may ask the person to confirm. Where the provider names no such address, or cannot be asked, the browser goes to the sign-in page and the person stays signed in at the provider.

```yaml
auth:
  organization: Example Organization
sources: []
```

The mode is fixed at the first start of the server: it is stored in the application database, and a server whose mapping names another mode does not start. To turn sign-in on, use a fresh application database. Do not remove the `auth` block and run a release that predates this check, which would not compare the mode. A change to the block applies after a restart.

### The links section

The top-level `links` block turns on [signed deep links](signed-links.md). It needs `auth.mode`.

<!-- keys: links -->
| Key | Required | What it does |
|---|---|---|
| `secret_env` | yes | The environment variable that holds the secret another system signs links with: 32 random bytes or more in base64 |
| `require_signature` | no | `true` refuses a link with no signature. Default `false`: such a link opens as before |

### The server section

The top-level `server` block is read only where `auth.mode` is set.

| Key | Required | What it does |
|---|---|---|
| `public_url` | with a mode | The address browsers use: `https://` and a host, or `http://` for `localhost`, `127.0.0.1` or `[::1]` alone. No path, query or user name |
| `trusted_proxies` | no | The addresses or CIDR ranges of the reverse proxies whose `X-Forwarded-Proto` and `X-Forwarded-For` are believed. Without it, no forwarding header is read |

The application does not serve TLS itself, so an `https` address needs a reverse proxy that ends TLS: a request is accepted when it comes from a trusted proxy that sends `X-Forwarded-Proto: https`; the proxy must overwrite what a client sent, and append or overwrite `X-Forwarded-For` with the address it received the request from. Over loopback `http` the request's `Host` must be that of the public address; outside a container the application must listen on a loopback address, and inside one the port must be published on loopback only. Any other request for sign-in or for a person is refused.

Cookies are not separated by port, so keep the host name of the public address for services you trust alike; loopback `http` assumes that every program on the machine is trusted.

### A source

<!-- keys: source -->
| Key | Required | What it does |
|---|---|---|
| `id` | yes | The source's name. Not a word the API uses as the first part of its own paths |
| `uri` | yes | Where the database is, with a Neo4j or Bolt scheme and no credentials |
| `database` | yes | The database name on that server |
| `auth` | yes | The environment variables that hold the login |
| `synthetic` | no | `true` marks a graph made of synthetic data and shows the *Synthetic data* badge. Where a sign-in mode is set and every source is marked synthetic, the sign-in page shows *Synthetic data* to visitors who have not signed in |
| `demo_case` | no | The entity and case reference the product opens first; only on a synthetic source. See [the demo case](../domain-packs/README.md#the-demo-case) |
| `budgets` | no | Limits, each up to its ceiling, see [the budgets](#the-budgets) |
| `vocabulary` | no | What this domain calls the case reference |
| `hidden_types` | no | Types to hide from a role: a map of `administrator`, `investigator` and `viewer`, each with `entities` and `relationships` lists of types this source declares. The people of a role see nothing of the types named for it on this source; a hidden entity type also hides every type that shares a label with it. Text of your own that names something hidden is not sent to an AI model for those people ([restricted types](technical-architecture.md#restricted-types)). Needs a sign-in mode |
| `entities` | yes | The entity types, at least one |
| `relationships` | no | The relationship types between entity types |
| `derived` | no | Relationships Neburyx computes along a path of mapped types; always shown as derived |
| `patterns` | no | Built-in patterns: a template bound to your types, with labels, or a definition written in your types (see [built-in definitions](#built-in-definitions)) |
| `style_rules` | no | How a node looks when one of its values matches a condition, declared once and explained in the legend; see [style rules](#style-rules) |

<!-- keys: auth -->
| Key | Required | What it does |
|---|---|---|
| `kind` | yes | Only `basic` |
| `username_env` | yes | The name of the environment variable that holds the user name |
| `password_env` | yes | The name of the environment variable that holds the password |

<!-- keys: vocabulary -->
| Key | Required | What it does |
|---|---|---|
| `case_ref` | no | What the case reference is called in this domain |

<!-- keys: demo_case -->
| Key | Required | What it does |
|---|---|---|
| `entity` | yes | The entity the demo case opens on |
| `case_ref` | yes | The case reference the investigation carries |

<!-- keys: demo_case.entity -->
| Key | Required | What it does |
|---|---|---|
| `type` | yes | One of the source's entity types |
| `id` | yes | The stable ID of an entity of that type |

#### Hiding types from a role

`hidden_types` names the types of this source that the people of a role do not see. The roles are `administrator`, `investigator` and `viewer`; a role the key does not name has nothing hidden from it. A role holds `entities`, `relationships` or both, each a list of `type` names of this source. A rule needs a sign-in mode.

```yaml
server:
  public_url: "http://localhost:8080"
auth:
  mode: user_based
  totp_key_env: NEBURYX_TOTP_KEY
sources:
  - id: my-graph
    uri: "neo4j+s://graph.example.test:7687"
    database: neo4j
    auth: { kind: basic, username_env: GRAPH_USER, password_env: GRAPH_PASSWORD }
    hidden_types:
      viewer:
        relationships: [HOLDS_ACCOUNT]
      investigator:
        entities: [account]
    entities:
      - type: customer
        label: Customer
        stable_id: customerId
      - type: account
        label: Account
        stable_id: accountId
    relationships:
      - type: HOLDS_ACCOUNT
        from: customer
        to: account
```

A hidden entity type also hides every entity type that shares a label with it, and every relationship that touches it. A rule takes effect only once it is recorded: [Hide types from a role](grants.md#hide-types-from-a-role) gives the steps, and what a rule does not do.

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

### An entity type

<!-- keys: entity -->
| Key | Required | What it does |
|---|---|---|
| `type` | yes | The name Neburyx uses for the type |
| `label` | yes | The label the nodes carry in your graph |
| `description` | no | A plain-text meaning of the type, 1 to 300 characters with no control characters. The assistant may quote it, as a cited line, when an analyst asks what the type means. Write what the type is, not a verdict or a policy: a description that holds a word of the assistant's verdict list is not used (the assistant answers a question about the type as if it had no description) and the start-up log names the type with a warning, `assistant.description_withheld`, without the text |
| `stable_id` | yes | The property that identifies a record; must be unique. It may be a `pii` field: the type is then *keyed*, see [keyed identifiers](../domain-packs/README.md#an-entity-type-whose-identifier-is-personal-data) |
| `title` | no | A title built from properties, such as `"Account {accountId}"`. Without one, the title is the stable ID. A title built from a `pii` field is masked with it |
| `search` | no | Properties that search reads. Each needs an index |
| `reference` | no | Indexed values that appear on other records; used only to list related records |
| `pii` | no | Critical fields, shown masked. With no sign-in mode each person chooses. Where a sign-in mode is set they are masked until a person who may turns masking off: an Administrator, on a source they are granted, or an Investigator with the [sensitive-properties grant](grants.md#the-sensitive-properties-grant) on it. Each such reveal is recorded. A bare name, or `{ property, class }`; see [keyed identifiers](../domain-packs/README.md#an-entity-type-whose-identifier-is-personal-data) |
| `filterable` | no | Properties the client may filter loaded items by, and that a filtered expansion may name in a condition (see [filtered expansion](filtered-expansion.md)) |
| `kinds` | no | The kind of a filterable property, by name: one of `text`, `number`, `boolean`, `date`, `dateTime`, `localDateTime`, `time`, `localTime`. Screens show it beside the property; a property without one is shown as `unknown`. A kind decides how the Filters panel offers the property (a choice of values for `text` and `boolean`, a range for `number` and the date and time kinds) and what a saved property filter means: a saved filter keeps the kind it was made with, and when the mapping later declares another kind the filter is dropped (listed as "the kind of value changed"). A kind never changes what a pattern does. Declaring `kinds` changes the source's configuration hash, so the source is checked again and open investigations on it show that the mapping changed; an older image refuses the key, so remove `kinds` before rolling back |
| `property_display` | no | How screens name a property and the unit it is measured in, by property name: `{ amount: { label: amount, unit: USD } }`. `label` (at most 80 characters, plain text) replaces the property name in the Filters panel; `unit` (at most 20) is written after the label of a range ("Transaction amount · USD"), while a choice of values keeps "property filter" ("Account status · property filter"); each is optional, one at least is given, and a name must be a property the type names. Values are never relabelled: they show as the source holds them. Declaring it changes the source's configuration hash; an older image refuses the key, so remove it before rolling back |
| `sortable` | no | Properties a page may be ranked by: an expansion ranked by a property on the server (see [filtered expansion](filtered-expansion.md)) |
| `link` | no | An `https` template that opens the record in your own system; see [links](../domain-packs/README.md#links-to-a-source-record) |
| `link_carries_value` | no | `true` allows a link on a keyed type to carry the value itself |
| `display` | no | How the type looks |
| `degree` | no | A property you keep yourself that holds a node's relationship count, used above the cap; see [degree counts](../domain-packs/README.md#degree-counts-you-maintain-yourself) |
| `analysis_role` | no | `identifier` marks a type whose values are compared across records; `actor` marks a type whose records are the parties of a link |
| `identifier_value_property` | no | on an `identifier` type: the property that holds the identifier's value; it is one the type already reads |
| `intermediary` | no | marks a type that stands for a link between two others: `first_leg` and `second_leg` (two different stored relationship types, the first ending at this type and the second starting at it), and optionally `value_property`, `time_property` and `unit` or `unit_property`, all properties the type already reads; a type has one role, so it is not also an `identifier` or an `actor` |
| `screening` | no | Which properties carry a name and which carry an identifier, for screening against the lists you approved; see [Screening roles](#screening-roles) |

<!-- keys: display -->
| Key | Required | What it does |
|---|---|---|
| `name` | no | The name shown on the canvas, in the legend and in menus; without one, the label is shown exactly as written |
| `icon` | no | One of the product's fixed icons |
| `key_properties` | no | The properties shown first; without them, the stable ID, then the `search` and `filterable` properties in listed order, without `pii` properties, at most three |
| `state_property` | no | The property that gives the "Type · state" line on a node |

<!-- keys: pii -->
| Key | Required | What it does |
|---|---|---|
| `property` | yes | The property that holds personal data |
| `class` | no | Picks the shape of the mask: `name`, `email`, `phone`, `date` or `text`. A field with no class, or a class that does not fit, gets the full mask |

A source may mark at most 2,000 properties `pii`, counted over all its entity types, and a `Type.property` name among them is at most 512 characters. A mapping over either limit stops the start.

While masking is on, a query of the [Ask folder](ai-preview.md#the-ask-folder) that touches a `pii` property is refused, so that nobody can search, filter or sort by a value they are not shown. A property of the same name counts on any entity type, and so does a use the query text does not name; [the rules](ai-preview.md#file-queries-while-masking-is-on) say which. The shipped by-name queries of the two domain packs filter by a `pii` name, so they are refused while masking is on. Where a sign-in mode is set masking is on until a person who may [turn masking off](grants.md#the-sensitive-properties-grant), so such a query is refused for everyone else, and for them until they do.

<!-- keys: degree -->
| Key | Required | What it does |
|---|---|---|
| `type` | yes | A relationship type this entity has in the mapping |
| `direction` | yes | `out` or `in` |
| `property` | yes | The node property that holds the count for that pair |
| `observed_at` | no | A node property that holds when the count was computed |

Neither property may be the `stable_id` of any entity type: a node can carry the labels of two types, and the number would then be read back as a reference. A mapping that does this is refused at start and by `test-source`.

### Screening roles

An entity type may say which of its properties carry a name and which carry an identifier, so that screening against the lists you approved (see [Watchlists](watchlists.md)) compares those values and nothing else. A mapping without a `screening` block behaves exactly as it did before, and an entity type without one is reported as not screened, never as "no match".

<!-- keys: screening -->
| Key | Required | What it does |
|---|---|---|
| `names` | no | Properties that carry a name |
| `identifiers` | no | Properties that carry an identifier, each with the kind your lists use for it |

<!-- keys: screening.identifier -->
| Key | Required | What it does |
|---|---|---|
| `property` | yes | The property that carries the identifier |
| `kind` | yes | The kind of the identifier as your lists name it, such as `phone` (plain text, at most 128 characters) |

The rules, each refused when the mapping loads (and by `neburyx test-source`), with the entity type's place in the file:

- The block names at least one property.
- A property is one the entity type already reads (its stable ID, title, `search`, `reference`, `pii` or `filterable` properties, or the ones its `display` shows): a role never widens what Neburyx reads.
- A property is named once in the block.

```yaml
sources:
  - id: screening-example
    uri: "bolt://graph.example.test:7687"
    database: neo4j
    auth: { kind: basic, username_env: EXAMPLE_USER, password_env: EXAMPLE_PASSWORD }
    entities:
      - type: person
        label: Person
        stable_id: personId
        pii: [{ property: fullName, class: name }, { property: phone, class: phone }]
        screening: { names: [fullName], identifiers: [{ property: phone, kind: phone }] }
```

A domain pack ships these as defaults; the mapping file you run is the only source, so copy a pack and change or delete its block in your own file. Nothing restores one you removed.

### A relationship type

<!-- keys: relationship -->
| Key | Required | What it does |
|---|---|---|
| `type` | yes | The relationship type in your graph |
| `from` | yes | The entity type at the start |
| `to` | yes | The entity type at the end |
| `description` | no | A plain-text meaning of the relationship type, 1 to 300 characters with no control characters. The assistant may quote it, as a cited line, when an analyst asks what the type means. Write what the type is, not a verdict or a policy: a description that holds a word of the assistant's verdict list is not used (the assistant answers a question about the type as if it had no description) and the start-up log names the type with a warning, `assistant.description_withheld`, without the text |
| `stable_id` | no | Recommended: with it each relationship is an item of its own and pages continue without a repeat; without it the type is shown as aggregate relationships. See [a paged relationship type](../domain-packs/README.md#a-relationship-type-that-is-paged) |
| `observed_at` | no | The temporal property used to order and filter, and the one an expansion's time window follows: a relationship type with no `observed_at` is not filtered by a window |
| `evidence` | no | Properties that refer to source records. Each needs an index |
| `filterable` | no | Properties the client may filter loaded relationships by, and that a filtered expansion may name in a condition (see [filtered expansion](filtered-expansion.md)) |
| `kinds` | no | As for an entity type; a key is a filterable property, or the row's `observed_at` |
| `property_display` | no | As for an entity type; a key is a property the row names (stable ID, `observed_at`, evidence or filterable) |
| `sortable` | no | Properties a page may be ranked by: an expansion ranked by a property on the server (see [filtered expansion](filtered-expansion.md)) |
| `evidence_link` | no | An `https` template for opening an evidence record in your own system; see [links](../domain-packs/README.md#links-to-a-source-record) |
| `analysis` | no | The roles of the relationship type for analysis: its value, time and unit; see below |

<!-- keys: analysis -->
| Key | Required | What it does |
|---|---|---|
| `value_property` | no | The property that carries the amount |
| `time_property` | no | The property that carries when |
| `unit` | no | The unit as fixed plain text, such as a currency code |
| `unit_property` | no | The property that holds the unit of each relationship |

**What the assistant shows of a property.** The assistant (the AI preview) cites lines the server writes from what the gate returned, and the line of an element it reads through a tool carries the same properties as the line of an element in the view: the properties the mapping projects for the type, masked as the view is masked. An amount is therefore shown when its property is listed among the entity type's `key_properties` or `filterable` properties. An amount on a stored relationship (one with a `stable_id`) is shown when it is listed as the relationship type's `filterable`; a relationship with no `stable_id` is an aggregate and shows no property. The mapping needs no other key for it.

### Roles for analysis

Optional keys say which parts of a source carry meaning for analysis. A mapping that has none of them behaves exactly as it did before, and the file you give Neburyx is the only place a role comes from: nothing is merged in from a pack, and a role you remove stays removed.

- `analysis_role: identifier` on an entity type marks a type whose values are compared across records, such as a device or a phone number.
- `analysis_role: actor` on an entity type marks a type whose records are the parties of a link, such as the two ends of a transfer.
- `identifier_value_property` on an `identifier` type names the property that holds the identifier's value itself (the number or address). It must be a property the type already reads. If that property has a `pii` class, the class goes with it.
- `intermediary` on an entity type marks a type that stands for a link between two others. It gives `first_leg` and `second_leg`, two different stored relationship types (each has a `stable_id`): the first ends at this type and the second starts at it. It may also give `value_property`, `time_property` and a unit (`unit` or `unit_property`), each a property of this type that the type already reads.
- `analysis` on a relationship type names the property that carries the amount (`value_property`), the property that carries when (`time_property`) and the unit, either as fixed text (`unit`) or as a property of each relationship (`unit_property`).

The rules, each refused when the mapping loads (and by `neburyx test-source`), with the key and its place in the file:

- An entity type has one role: `identifier`, `actor` or `intermediary`, not two. `identifier_value_property` is set only on an `identifier` type.
- Each leg of an `intermediary` is a relationship type of the source with a `stable_id`; the two legs are different types, the first ends at the intermediary type and the second starts at it. Its value, time and unit properties follow the same rules as the `analysis` block below (three different properties, none of them the type's `stable_id`, a unit only with a value), and are properties the type already reads.
- The `analysis` block names at least one role.
- A role property is one the relationship type already reads: its `observed_at`, an `evidence` property or a `filterable` property. A role never widens what Neburyx reads, so add the property to `evidence` or `filterable` first.
- `value_property`, `time_property` and `unit_property` are three different properties, and none of them is the relationship type's `stable_id`.
- A unit needs a `value_property`, and `unit` and `unit_property` are not given together. A `unit` is plain text of 1 to 20 characters.

```yaml
sources:
  - id: roles-example
    uri: "bolt://graph.example.test:7687"
    database: neo4j
    auth: { kind: basic, username_env: EXAMPLE_USER, password_env: EXAMPLE_PASSWORD }
    entities:
      - type: phone
        label: Phone
        stable_id: number
        analysis_role: identifier
      - type: person
        label: Person
        stable_id: personId
    relationships:
      - type: PAID
        from: person
        to: person
        stable_id: eventId
        observed_at: paidAt
        filterable: [amount]
        analysis:
          value_property: amount
          time_property: paidAt
          unit: XYZ
```

A domain pack ships roles as defaults in its `neburyx.yaml`. The mapping file you run is the only source of roles: copy a pack, then change or delete its roles in your own file. Nothing restores a role you removed.

### Derived relationships and presets

<!-- keys: derived -->
| Key | Required | What it does |
|---|---|---|
| `id` | yes | The name of the rule |
| `from` | yes | The entity type at the start |
| `to` | yes | The entity type at the end |
| `via` | yes | The path that links them: an odd number of entries, at least three, alternating relationship type and entity type |
| `rule_version` | yes | A whole number from 1; raise it when the rule changes |
| `stop_list_property` | no | A property that marks values to ignore, such as a device shared by many. A node of an entity type the rule's chain passes through whose property is `true` is on the stop list: patterns and this rule skip it, every read of the node marks it with the quality flag `stop-listed` (never the property or its value, unless the type reads the property itself), and the Assistant's `shared_identifiers` leaves it out and counts it |

<!-- keys: pattern -->
| Key | Required | What it does |
|---|---|---|
| `id` | yes | The name of the pattern; no two patterns of a source share one |
| `name` | yes | The name shown to the person |
| `template` | no | With `bind`, and without a `definition`: a built-in template, `shared-attribute` or `linked-entities` |
| `bind` | no | With `template`: binds the template to your types: `anchor`, `attribute` and `via` for `shared-attribute`; `anchor`, `target` and `via` for `linked-entities` |
| `labels` | no | The labels of the preset's inputs (with a template) |
| `definition` | no | Instead of `template` and `bind`: a pattern definition in your types, as the pattern builder writes one: a start type and one to four steps, which may use a fan, a time order (with an optional maximum delay) or a cycle (see [the pattern definition](pattern-definition.md)) |
| `description` | no | With a definition: one plain sentence for the list, at most 160 characters |
| `group` | no | With a definition: the section it is listed in, at most 40 characters |
| `tag` | no | With a definition: the small label beside the name, at most 12 characters |

### Built-in definitions

A `patterns` entry with a `definition` is a built-in pattern an analyst runs from the Patterns panel without building it: it names your own entity and relationship types, so it is declared in your mapping. It holds no query text and is checked when the mapping loads, exactly as a saved definition is checked against the source (a type or relationship the mapping does not have, a time order on a relationship with no time property, a fan above `heavy_op_threshold`, a cycle longer than `max_hops`): a definition that fails stops the load, naming the pattern and the problem codes and where they are, never a value. An entry has a definition or a template, not both.

A value you write in a built-in pattern is visible to anyone who can list that source's patterns, including a person for whom the property it compares is masked. Do not write personal data there.

### Style rules

A style rule changes how a node looks when one value it carries matches a condition. It is declared in the mapping, applies to one entity type, and is explained in the legend under "Style rules · from neburyx.yaml". A new rule needs only an edit of the file and a reload (see [reloading the mapping](#reloading-the-mapping-while-you-edit-it)).

```yaml
sources:
  - id: orders
    uri: neo4j+s://graph.example.test:7687
    database: neo4j
    auth: { kind: basic, username_env: ORDERS_USER, password_env: ORDERS_PASSWORD }
    entities:
      - type: purchase
        label: Purchase
        stable_id: purchaseId
        filterable: [status, total]
        kinds: { total: number }
        display: { icon: document, key_properties: [total, status], state_property: status }
    style_rules:
      - id: held-purchase
        label: Held for review
        applies_to: purchase
        when: { property: status, op: eq, value: held }
        effect: { badge: amber }
      - id: large-purchase
        label: Large purchase
        applies_to: purchase
        when: { property: total, op: gt, value: 2000 }
        effect: { size: larger }
```

A rule has these keys: `id` (unique in the source), `label` (the legend's text, at most 80 characters), `applies_to` (one entity type of the mapping; relationship types are not supported), `when` and `effect`.

- **One condition.** `when` is `{ property, op, value }`: no expression and no text a database reads. The operators are `eq`, `in` (a list of 1 to 20 values), `gt`, `gte`, `lt`, `lte` and `between` (a list of two values, the low end and the high end, both included). `eq` and `in` suit any mapped property. The ordering operators (`gt`, `gte`, `lt`, `lte`, `between`) need a **filterable** property with a declared kind of `number`, a date kind or a time kind (`kinds`, see [an entity type](#an-entity-type)); declaring it also makes the property available to the expand filters.
- **How values compare.** A value is compared by the kind of data the node carries: numbers by numeric value, `dateTime` as a moment in time, and the other kinds as the local value they are. A value of another kind does not match; nothing is converted, so the text `"2450"` does not match the number 2450. A value that is missing, masked or removed by your access policy gives no match.
- **One effect.** `effect` has exactly one of `badge` or `color` (a tone: `amber`, `red`, `green`, `blue` or `gray`), `icon` (one of the icon keys of the mapping) or `size` (`larger`).
- **Which rule wins.** For one kind of effect on one node, the first matching rule in the file wins. A node that matches several rules shows each kind of effect once, and the legend says which rule applies where two rules of one type and one kind overlap.
- **Personal data.** A rule on a `pii` property is refused, so a rule cannot change how an item looks from a value the person is not allowed to see. Rules run after your access policy, and a rule never causes a read of the source.

A rule that cannot be used stops the mapping from loading, naming the path of what is wrong and the reason, never a value: a property marked `pii`, a property that is not mapped for the type, a type that is not an entity type of the source, an `id` used twice, an operator that does not suit the property's declared kind, a value that does not suit it, or an effect that is not exactly one of the four.

### The budgets

A mapping may set a value up to the ceiling, never above it; the keys the table below gives "no ceiling" are not capped, `ranked_read_max_neighbors` among them, because a source sets that one from what its own graph measures (a higher value reads more before a ranking is refused, and the read budgets still bound each read). `default_page` is 10 to 50 and not above `max_page`; when `max_page` is below 25 and `default_page` is omitted, the default page is `max_page`.

`max_value_bytes` is 1024 bytes unless the mapping sets it, and may be set up to 16384: the default covers the measured size of nearly every mapped value with a margin, and the ceiling is the most a mapping may raise the bound to; it does not bound a read by itself, see [the most one read returns](#the-most-one-read-returns). Its minimum is the size of the full mask, so a masked value always fits. The default is the next power of two at or above 16 times the p99.9 size of the values of a measured sample of mapped values (34 bytes, so 1024 bytes); the ceiling is 16 times the default (16384 bytes); the minimum is the byte length of the full mask (18 bytes). The sample is of short structured fields: it is a floor, so raise the bound up to the ceiling when your values are longer. A text value over the bound is cut to the longest start that fits, at a character boundary (a character drawn from several code points, such as a flag or an accented letter written in two parts, may be split); any other value over the bound (a number, a date or time, a point, a list or a map) is left out, since part of it would read as another value. Either way the property carries `truncated` with the limit that applied, and a title over the bound is cut the same way and labelled on its `display`. A masked value is never cut: the mask is made from the whole value, and a mask longer than the bound is shown as the full mask.

<!-- budgets -->
| Key | Minimum | Ceiling | Default | What it limits |
|---|---|---|---|---|
| `timeout_ms` | 1 | 10000 | 5000 | How long one read may run. It is also how long the product waits to make a connection to the source, and a slow lookup of the source's name counts against it: if the name takes several seconds to resolve, raise it or give an address in `uri` |
| `max_page` | 1 | 50 | 50 | The largest page a read may return |
| `default_page` | 10 | 50 | 25 | The page size when none is asked for |
| `max_hops` | 1 | 4 | 4 | The most hops a read may take: the gate refuses a request for more than the lower of this and the template's own maximum, with `QUERY_BUDGET_EXCEEDED` and `details.maxHops` |
| `path_results_cap` | 1 | 25 | 25 | The most results a path read (`POST /v1/graph/paths`) may ask for: the gate refuses a larger `limit` with `QUERY_BUDGET_EXCEEDED` |
| `user_concurrency` | 1 | 8 | 2 | Reads one person may have running on the source |
| `source_concurrency` | 1 | 256 | 32 | Reads running on the source at once |
| `queue_wait_ms` | 1 | 5000 | 2000 | How long a read waits for a slot before the answer is `SOURCE_BUSY` |
| `breaker_failures` | 1 | 100 | 5 | Timed-out reads in the window that open the circuit breaker, see [the circuit breaker](circuit-breaker.md) |
| `breaker_window_ms` | 1000 | 600000 | 60000 | The window those timeouts are counted in |
| `breaker_cooldown_ms` | 1000 | 600000 | 30000 | How long the breaker stays open |
| `ranked_read_max_neighbors` | 1 | no ceiling | 100000 | The most relationships a ranking of a node's neighbors may have to match before it is read: a ranking over a node whose relationships of the types it reads are above this is refused before the read, with an offer of a narrower read. The default is derived from the measurements in [benchmarks/ranked-read.md](benchmarks/ranked-read.md); a source on a slower server sets it lower |
| `heavy_op_threshold` | 1 | no ceiling | 500 | The number of relationships above which a node counts as heavy: its count stops there and is reported as a lower bound, and an expansion estimated above it is warned about before it is sent (the warning never refuses) |
| `requests_per_minute` | 1 | no ceiling | 120 | Requests one person may make on the source in any 60 seconds, see [concurrency](concurrency.md) |
| `max_value_bytes` | 18 | 16384 | 1024 | The most bytes one property value or title may take in a result, counted as UTF-8 for text and as compact JSON for any other value. It does not apply to identifiers, which have a fixed cap of their own, see [identifiers](#identifiers-have-a-fixed-cap) |

#### The most one read returns

`max_value_bytes` bounds each value, not the read as a whole, and its ceiling alone does not keep one read bounded; each identifier is held to the fixed cap instead, see [identifiers](#identifiers-have-a-fixed-cap). The figure below is a worst case for a given mapping and budgets: the most bytes the items of one read can take as JSON. It is reached only by a read whose every value is at the bound and made of characters that JSON escapes. `max_page` sets how many results a page holds, and `heavy_op_threshold` sets how many nodes and relationships a file query may return. `properties` is the most mapped properties of one entity or relationship type, and `longest_name` is the longest type name or property key of the mapping, in bytes. `max_stable_id_bytes` is the fixed cap of an identifier, and `elements_per_result` is the most nodes and relationships one result can return. That is a shared-attribute match with the shared nodes it shows and the relationships to each, or a path of `max_hops` at its ceiling. The `*_envelope` terms are the fixed bytes around a property, a node or relationship, a cursor and a page that hold no value. These terms, `max_stable_id_bytes` and `elements_per_result` are constants of the product.

The factors that set the figure are these:

- JSON escaping of text: a value of `max_value_bytes` takes at most six times as many bytes in JSON, when every character is escaped.
- JSON escaping of an identifier: an identifier of `max_stable_id_bytes` takes at most six times as many bytes in JSON, whatever `max_value_bytes` is.
- Evidence doubling: a property of an element can be shown a second time as evidence, so the figure counts each property twice, the second time at the size of an identifier.
- The number of mapped properties and the longest name: each property carries its name, so the figure grows with both.
- `heavy_op_threshold`, which has no ceiling: when it is above the most elements a page of results can hold, it sets the number of elements, so the figure grows with it without limit.

For a reference mapping with five mapped properties on its widest type and a longest name of 9 bytes, at the default budgets (`max_value_bytes` 1024, `max_page` 50, `heavy_op_threshold` 500), the figure is 51,327,142 bytes. A mapping with more or longer properties, a higher `max_value_bytes` or a higher `heavy_op_threshold` has a larger figure. It is a worst case, not a size a read is expected to reach: a value at the bound seldom escapes to six bytes a character.

<!-- read-bytes -->
```text
value = 6 * max_value_bytes + 2
identifier = 6 * max_stable_id_bytes + 2
name = 6 * longest_name + 2
property = name + value + property_envelope
evidence = name + identifier + property_envelope
element = properties * (property + evidence) + value + 5 * identifier + 4 * name + element_envelope
elements = max(heavy_op_threshold, max_page * elements_per_result + 2)
cursor = value + 2 * identifier + cursor_envelope
read = elements * element + cursor + page_envelope
```

Each kind of item that carries a value of the source counts in the figure, and each is kept to its bound in one of three ways. The bound step cuts a value or leaves it out with a label. The identifier rule leaves out an identifier over the fixed cap and never cuts it, since part of an identifier would name another record. The cursor check withholds the cursor of a next page whose position would show a value over the bound or a stable ID over the cap.

<!-- read-kinds -->
| Kind | Kept to the bound by | Term |
|---|---|---|
| property values | cut | `property`, one for each mapped property of an element |
| titles | cut | one `value` of an element |
| unreferenced records | cut | an element |
| aggregate-sample members | cut | an element |
| evidence records | identifier | `evidence`, one for each mapped property of an element |
| links and matches | identifier | the stable IDs of an element, of its ends and of the link to it: the `identifier` terms of an element |
| cursor | cursor check | `cursor` |

##### Identifiers have a fixed cap

An identifier (the stable ID of a record or a relationship, an evidence reference, the stable ID in a cursor position) is capped at a fixed 400 bytes, counted as UTF-8, whatever `max_value_bytes` is, for an ID that a read returns from the source on its own. Lowering `max_value_bytes` never drops a record or a reference, so any ID the product returns can be asked for again; even at the minimum of 18 bytes a 36-byte ID such as a UUID keeps its reference. A time is a value and follows `max_value_bytes`.

The identifier rule applies to the types whose references are not keyed, since a keyed reference is a token of fixed length:

- A record whose stable ID is over the cap gets no reference. A search lists it as unreferenced, with the reason `stable-id-over-bound`, and any other read leaves it out and counts it under that reason.
- A relationship whose stable ID is over the cap is shown as one with no stable ID.
- A pattern hop or a path step whose stable ID is over the cap is shown without it, and the path is kept.
- An evidence reference over the cap is shown as unreadable.
- A time over the bound is left out.
- An ID the caller supplies in a request (to look up, open, read saved references, load a relationship) is not held to the cap: the read only echoes it, so its size is bounded by the request itself, up to the longest value the API accepts (100,000 UTF-16 code units). A long reference that a person or a saved investigation holds is still looked up, opened and read exact; it is a record the source returns on its own with an ID over the cap that gets no reference, and so is added to no result. The per-read figure above counts the identifiers a read discovers. An echoed ID is repeated wherever the read refers to its record (each relationship end, aggregate reference, match, hop and path step), so it can add up to about `elements * 2 * (6 * its length + 2)` bytes to that figure: a read about a long supplied reference can exceed the figure in proportion to that reference. The amount stays finite, since the elements of a read are bounded by `max_page` or `heavy_op_threshold`.
- None of these is counted as a cut value.

An expansion page also carries `endsOverBound`, present only when above zero: the number of relationships of that page left out because an end's stable ID is over the cap (an aggregate counts its members), with the quality `exact` for the rows that page read. Only relationships the mapping would show as an edge are counted. The page lists them as `unreferencedLinks`, one entry for each relationship type, direction and far entity type (with `members` when more than one), and never an ID, a title or a reference of the far end; the members add up to `endsOverBound`. When a cursor is withheld, the read still says that there is more. A pattern run shows the `readBounded` notice. An expansion's page carries `nextPageWithheld`, and its count is the one read for the count, or unknown. A search cursor holds no value of the source, so it is never withheld.

Reads of the product's own system templates (the connection, privilege, index and schema checks) return names, counts and flags, never a value of the source, so nothing in them is cut. A stored answer replayed for a repeated request keeps the bound it was read under.

## Defaults

Only `type`, `label` and `stable_id` are required for an entity type, so a minimal mapping is usable on day one: a generic icon, the stable ID as the title, the first mapped properties as key properties, no style rules. The mapping is the projection list: a property that is not mapped is never read or shown.

## Drafting a mapping with neburyx init

`neburyx init` reads the schema of a graph database and writes a draft mapping, so that you fill in a few choices instead of writing the file. It reads names only: the labels, relationship types and property keys the database holds, and its indexes and constraints. It never reads a property value, so none is in the draft. It needs no application database and no mapping file; it needs the address of the source and the names of the two environment variables that hold the login.

```bash
GRAPH_USER=… GRAPH_PASSWORD=… neburyx init --source my-graph --uri bolt://graph.example:7687 --username-env GRAPH_USER --password-env GRAPH_PASSWORD --out neburyx.yaml
```

| Flag | Meaning |
|---|---|
| `--source` | Required. The ID of the source in the draft, written by the same rule as a source `id` in a mapping |
| `--uri` | Required. The address of the server, checked by the same rule as a source `uri` |
| `--database` | The database to read. It defaults to `neo4j` |
| `--username-env`, `--password-env` | The names of the environment variables that hold the login. They default to `NEO4J_USERNAME` and `NEO4J_PASSWORD`, and the draft writes the same names into its `auth` block. Their values are never printed or written |
| `--connect-wait-ms` | How long the first connection may take, in milliseconds: it sets the wait for a connection, the timeout to make one and the timeout of each read of `init`. It defaults to 8000 and may be from 1000 to 9000 (a read ends after 10,000 ms whatever the wait). A name that resolves to an address that does not answer can take longer than the 2,000 ms the rest of the product waits for a connection. A connection that could not be made in time is reported as `The source could not be reached.` |
| `--out` | A file to write the draft to. It must not exist: `init` never overwrites a file. Without it the draft goes to standard output |

A worked run on the banking demo graph (`domain-packs/banking-fraud`, built by `tools/demo-graph`), trimmed. The draft is what `init` printed for that database; the stable ID candidates are the properties of its uniqueness constraints, the `search` candidates are its indexes:

```bash
GRAPH_USER=… GRAPH_PASSWORD=… neburyx init --source banking-demo --uri bolt://graph.example:7687 --database banking --username-env GRAPH_USER --password-env GRAPH_PASSWORD
```

```text
sources:
  - id: "banking-demo"
    uri: "bolt://graph.example:7687"
    database: "banking"
    auth:
      kind: basic
      username_env: GRAPH_USER
      password_env: GRAPH_PASSWORD
    entities:
      # TODO: keep the labels that are entity types and delete the others; rename a type if you want a different name in the app.
      - type: "Account"
        label: "Account"
        # stable ID: the property that names one node. Properties on a uniqueness or key constraint of this label: accountId
        stable_id: TODO
        # TODO search: a list of properties people search by. Properties on a range or text index of this label: accountId, holderName
        # TODO pii: the properties that hold personal data
      ...
    relationships:
      - type: "CONNECTS_FROM"
        from: TODO
        to: TODO
      ...

# ...
# Constraints:
#   constraint_126b626e: UNIQUENESS on label Merchant, properties merchantId
#   constraint_2ca2ecf: UNIQUENESS on label Device, properties fingerprint
#   ...
```

The login should be one that can only read. `init` reads through a read-only session, with a few fixed reads, and writes nothing to the source. The reads follow the product's rules (the gate, the mapping's default budgets and its request deadline of 10,000 ms) with one difference: the connection wait, the connection timeout and the read timeout of these reads are the value of `--connect-wait-ms`, 8,000 ms unless you say otherwise. Each list it reads (labels, relationship types, property keys, indexes, constraints) is cut at 500 names. When a list is cut, the draft says that the database has more than 500 of that kind and that the list is partial; it never states a count it did not read.

The draft has one entity type for each label, with `stable_id: TODO`, and one relationship type for each relationship type, with `from: TODO` and `to: TODO`. Next to each entity type it lists, as comments, the properties on a uniqueness or key constraint of the label (candidates for the stable ID) and the properties on a range or text index of the label (candidates for `search`), with a `TODO` comment for `search` and for `pii`. At the end it lists everything it read: every property key, index and constraint. A `TODO` marks a choice only you can make:

1. Keep the labels that are entity types and delete the others, and rename a type if you want a different name in the app.
2. Replace each `stable_id: TODO` with the property that names one node of the label.
3. Replace `from` and `to` of each relationship type with entity types of the draft, or delete the relationship type.
4. Turn the `search` and `pii` comments into `search:` and `pii:` lists where you want them.

An entity type or relationship type that keeps a `TODO` is not a passing mapping: the loader refuses a `from` or `to` that names no entity type, and `neburyx test-source` reports a `stable_id` that no index or constraint covers. When a name read from the database is itself `TODO`, the draft writes the markers with a different text, so a marker never names a real label or property. When the database has no labels there is nothing to draft from: `init` says so, writes nothing and exits `1`.

`init` exits `0` when it made a draft (it also says how many places to fill in, and whether a list was cut), `1` when it could not (the source could not be reached or refused the sign-in or a read, the database has no labels, or the file exists), and `2` for a usage error or an address, database name or ID that a mapping would refuse. When the draft is filled in, check it with `neburyx test-source`, as described next.

## Reloading the mapping while you edit it

While you write a mapping you can have the running API read the file again each time you save it. Set `NEBURYX_DEV=1` before the API starts (with `pnpm dev`, set it in your shell before the command; see [run locally](run-locally.md)) and the API watches the folder of the file `NEBURYX_CONFIG` names. A moment after a save it reads the file as it does at start, checks it, and, if it is good, serves from it with no restart: a new entity type can be explored, a new source appears on the Sources page and a removed one goes, and the profile of a source that changed is new. The API writes one line to its output for each reload (the IDs of the sources added, changed and removed) or for each refusal (why).

A reload keeps the mapping that works when it cannot use the file. It refuses, and says why in the output:

- a file that is not valid, with the same message and the same line and column as at start;
- a change to the address, the database or the names of the login variables of a source the API already serves, because that source's connection is made once (restart the API);
- a change to the types hidden from a role (restart the API);
- a change to the `ai` section, and, with the enterprise extension loaded, a change to the set of sources or to a budget, because those are checked once at start (restart the API);
- a mapping that the source gate refuses to build.

The environment (the logins themselves, `DATABASE_URL`) is read at start and needs a restart. Saved investigations are judged against the mapping the API holds, as after a restart: one whose source was removed says so. Without `NEBURYX_DEV`, or with any other value than `1`, the file is read once, at start, as always. The setting is for development; none of the files that ship sets it, and it is not for production.

## Checking a mapping

`test-source` checks one configured source. It needs the database of the application (`DATABASE_URL`, after `neburyx migrate` and one start of the API), the mapping (`NEBURYX_CONFIG`) and the variables that the mapping's `auth` names:

```bash
DATABASE_URL=… NEBURYX_CONFIG=… GRAPH_USER=… GRAPH_PASSWORD=… neburyx test-source --name my-graph
```

`--write-probe` also tries to create one node in a transaction that is always rolled back, to confirm the login cannot write. Use it only in a test environment, never against a source you cannot afford to touch. The command records the event `source.write_probe` before it tries the write, and tries none when the event cannot be stored.

It exits `0` for pass and warn; `1` for fail and for any configuration, mapping, database or run error; and `2` for a usage error or a source name that is not configured.

A mapping the product refuses when it starts, or when `test-source` loads it, prints the message described above: the problem, its place in the file and the identifiers involved, never a `uri`, `auth` or `link` value.

### The report

<!-- report-lines -->
| Line | Printed when |
|---|---|
| `Source` | always |
| `Outcome` | always: `pass`, `warn` or `fail` |
| `State` | always |
| `Reason` | the state has one |
| `Server` | always |
| `Version supported` | always |
| `Operations` | always |
| `Mapping` | always |
| `Keyed references` | an entity type has a personal-data stable ID |
| `Read-only` | always |
| `Login can write` | always |
| `Mapping checks` | always |
| `Checked at` | always |
| `Degree counts` | always |
| `Write probe` | with `--write-probe` |

`Mapping checks` is followed by one line for each finding, indented, with its severity and message.

### Read-only

`Read-only` says how the check came about. **Privileges inspected** means the server listed the login's privileges and none lets it write. **Write probe** means the opt-in probe was used. **Not verified** means neither could be done, and `Login can write` then says `unknown`. Not verified is stated honestly: it is not a pass. A Neo4j Community server cannot list privileges, so on a Community demo server the report says `Read-only: not verified` and `Login can write: unknown`.

A login that can write makes the outcome `warn`, never `fail`.

### The reason

When `Reason` is printed, it is one of these. Each says what to do.

<!-- reasons -->
| Reason | What to do |
|---|---|
| The source could not be reached. | Check the `uri`, the network and that the server is running |
| The source refused the sign-in. | Check the user name and password in the variables the mapping names |
| The credentials named in the mapping are not set. | Set the variables `username_env` and `password_env` name |
| The database named in the mapping does not exist on the server. | Check `database` |
| The source refused the read. | Give the login the right to read |
| The source did not answer in time. | Try again; if it repeats, check the load on the server |
| The server version is not on the support matrix. | On Neo4j, use 5.26 LTS or a 2026 release |
| The server listed privileges that could not be read, so read-only is not verified. | Read-only stays unverified; check the login by hand |
| The login can write to the source; give Neburyx a login that can only read. | Give Neburyx a read-only login |

When the mapping does not fit the source, the reason takes one of three forms, depending on the findings. The reasons above come first: a login that can write, an unsupported version and privileges that could not be read take precedence over the two warning forms, and `(and <n> more)` is printed only when more than one check fails.

<!-- reasons: mapping -->
| Form | When |
|---|---|
| `The mapping does not fit the source: <message> (and <n> more). Fix the source, then run test-source or test it from the Sources page.` | a finding fails |
| `The mapping could not be fully checked: <message>` | something was not verified |
| `The mapping has warnings: <message>` | a finding warns |

### The degree counts

For each entity type that is the start or the end of a relationship type, `test-source` asks whether the server can count a node's relationships cheaply, and prints `cheap`, `not cheap` or `could not tell` for it, and the server it was found on. A degree count adds warnings and never changes the outcome or the state.

## The mapping checks

`test-source` reads the database's schema, one read after another through the same gate as every other read, and compares it with the mapping. It never creates anything: when a check asks for an index or a constraint, you or your database owner creates it, using the database's own documentation on [indexes](https://neo4j.com/docs/cypher-manual/current/indexes/) and [constraints](https://neo4j.com/docs/cypher-manual/current/constraints/).

A **fail** stops the start when the source answers the start-up check, and the message lists each failing finding. For a source that was down at start, the check runs when it first answers, and a fail then sets the source to `unavailable` with the reason while the API keeps running (see [source state](source-state.md)). A **warn** stops nothing. **info** is advice.

<!-- checks -->
| Check | Severity | What it means, and what to change |
|---|---|---|
| `label` | fail | No node carries the entity type's label. Fix `label`, or the graph |
| `relationship-type` | fail | No relationship of the type exists. Fix `type`, or the graph |
| `search-index` | fail | A `search` property has no index. Create a single-property RANGE or TEXT index on that label and property |
| `reference-index` | fail | A `reference` property has no index. Create a single-property RANGE or TEXT index on that label and property |
| `evidence-index` | fail | An `evidence` property has no index. Create a single-property RANGE or TEXT index on that relationship type and property |
| `index-failed` | fail | An index exists but cannot be used. Rebuild it |
| `stable-id-unindexed` | fail | An entity's `stable_id` has neither a uniqueness constraint nor a RANGE index. Create a uniqueness constraint |
| `stable-id-unique` | fail | The `stable_id` holds a value on more than one node. Make the values unique, then create a uniqueness constraint |
| `sort-index` | warn | A relationship's `observed_at` has no index. Create a single-property RANGE or TEXT index on that relationship type and property |
| `index-building` | warn | An index is still being built. Wait and run the check again |
| `stable-id-unenforced` | warn | The `stable_id` has a RANGE index but no constraint. No duplicate was found; create a uniqueness constraint so it stays unique |
| `rel-stable-id-unindexed` | warn | A relationship's `stable_id` has no index. Create an index on that relationship type and property |
| `rel-stable-id-unconstrained` | info | A relationship's `stable_id` has no uniqueness constraint. Advice: create one for paging without a repeat or a gap |
| `schema-refused` | warn | The login may not list the schema. The checks were not verified |
| `schema-unreadable` | warn | The answer about the schema could not be read. The checks were not verified |
| `stable-id-unverified` | warn | The duplicate scan did not finish in time. The `stable_id` was not verified |

The messages, with the names in quotes written as placeholders. `<kind>` is `search`, `reference` or `stable id` for an entity type, and `evidence` or `sort` for a relationship type:

<!-- messages -->
| Check | Message |
|---|---|
| `label` | `Entity type "<entity type>" (label "<label>"): no node carries the label` |
| `relationship-type` | `Relationship type "<relationship type>" from "<from>" to "<to>": no relationship of the type exists` |
| `search-index` | `Entity type "<entity type>" (label "<label>"): no index on the search property "<property>"` |
| `reference-index` | `Entity type "<entity type>" (label "<label>"): no index on the reference property "<property>"` |
| `evidence-index` | `Relationship type "<relationship type>" from "<from>" to "<to>": no index on the evidence property "<property>"` |
| `sort-index` | `Relationship type "<relationship type>" from "<from>" to "<to>": no index on the sort property "<property>"` |
| `index-building` | `Entity type "<entity type>" (label "<label>"): the index on the <kind> property "<property>" is still being built` |
| `index-building` | `Relationship type "<relationship type>" from "<from>" to "<to>": the index on the <kind> property "<property>" is still being built` |
| `index-failed` | `Entity type "<entity type>" (label "<label>"): the index on the <kind> property "<property>" cannot be used` |
| `index-failed` | `Relationship type "<relationship type>" from "<from>" to "<to>": the index on the <kind> property "<property>" cannot be used` |
| `stable-id-unindexed` | `Entity type "<entity type>" (label "<label>"): the stable id property "<property>" needs a uniqueness constraint or a RANGE index` |
| `stable-id-unique` | `Entity type "<entity type>" (label "<label>"): <n> values occur more than once in the stable id property "<property>"` |
| `stable-id-unique` | `Entity type "<entity type>" (label "<label>"): 1 value occurs more than once in the stable id property "<property>"` |
| `stable-id-unenforced` | `Entity type "<entity type>" (label "<label>"): no constraint enforces that the stable id property "<property>" is unique; no duplicate was found` |
| `stable-id-unverified` | `Entity type "<entity type>" (label "<label>"): the stable id property "<property>" could not be checked for duplicates in time` |
| `rel-stable-id-unindexed` | `Relationship type "<relationship type>" from "<from>" to "<to>": no index on the stable id property "<property>"` |
| `rel-stable-id-unconstrained` | `Relationship type "<relationship type>" from "<from>" to "<to>": advice: a uniqueness constraint on the stable id property "<property>" is needed for paging without a repeat or a gap` |
| `schema-refused` | `The index checks were not verified because the login may not list indexes (grant SHOW INDEX and SHOW CONSTRAINT); a search on this source may scan.` |
| `schema-refused` | `The label and relationship type checks were not verified because the login may not list them.` |
| `schema-refused` | `The stable id checks were not verified because the login may not read the nodes.` |
| `schema-unreadable` | `The answer of the source about its <labels and relationship types, indexes or stable ids> could not be read, so that part of the mapping was not verified.` |

A check that could not finish never passes: when the schema read was refused or could not be read, or the duplicate scan timed out, the result is **not verified** (`schema-refused`, `schema-unreadable` and `stable-id-unverified`), and the report's `Mapping checks` line says `not verified`, unless a check also fails, in which case it says `fail`.

A `search` property without an online index is left out of search and named with the reason; the entity type's other properties are still searched.

## A worked example

This builds a mapping of the synthetic banking demo graph, which the demo environment loads (see [`deploy/demo`](../deploy/demo/README.md)). The shipped [`banking-fraud` pack](../domain-packs/banking-fraud/neburyx.yaml) is the complete mapping to copy from; the steps below build a part of it.

**Step 1: one entity type.**

```yaml
sources:
  - id: banking-demo
    uri: "bolt://demo-banking-graph:7687"
    database: neo4j
    auth: { kind: basic, username_env: DEMO_NEO4J_USER, password_env: DEMO_NEO4J_PASSWORD }
    synthetic: true
    entities:
      - type: account
        label: Account
        stable_id: accountId
```

**Step 2: more types and the relationships between them.**

```yaml
sources:
  - id: banking-demo
    uri: "bolt://demo-banking-graph:7687"
    database: neo4j
    auth: { kind: basic, username_env: DEMO_NEO4J_USER, password_env: DEMO_NEO4J_PASSWORD }
    synthetic: true
    entities:
      - type: account
        label: Account
        stable_id: accountId
      - type: customer
        label: Customer
        stable_id: customerId
      - type: device
        label: Device
        stable_id: fingerprint
    relationships:
      - type: HOLDS_ACCOUNT
        from: customer
        to: account
      - type: USES_DEVICE
        from: account
        to: device
        stable_id: eventId
        observed_at: lastSeen
        evidence: [sourceRecordId]
```

**Step 3: search, display and personal data.**

```yaml
sources:
  - id: banking-demo
    uri: "bolt://demo-banking-graph:7687"
    database: neo4j
    auth: { kind: basic, username_env: DEMO_NEO4J_USER, password_env: DEMO_NEO4J_PASSWORD }
    synthetic: true
    entities:
      - type: account
        label: Account
        stable_id: accountId
        title: "Account {accountId}"
        search: [accountId, holderName]
        pii: [{ property: holderName, class: name }, { property: phone, class: phone }]
        filterable: [status, accountKind]
        display: { icon: money, key_properties: [accountKind, status, openedOn], state_property: status }
      - type: customer
        label: Customer
        stable_id: customerId
        title: "{fullName}"
        search: [customerId, fullName]
        pii: [{ property: fullName, class: name }, { property: dateOfBirth, class: date }]
        display: { icon: person, key_properties: [customerId, segment] }
      - type: device
        label: Device
        stable_id: fingerprint
        search: [fingerprint]
        filterable: [platform]
        display: { icon: terminal, key_properties: [platform, firstSeen] }
    relationships:
      - type: HOLDS_ACCOUNT
        from: customer
        to: account
      - type: USES_DEVICE
        from: account
        to: device
        stable_id: eventId
        observed_at: lastSeen
        evidence: [sourceRecordId]
        filterable: [channel]
```

Run on the demo graph, the check passes with no finding. On a Neo4j Community server it prints `Read-only: not verified`, as explained above. If a label is wrong, say `Acount` for `Account`, the check fails and says so:

```text
  fail: Entity type "account" (label "Acount"): no node carries the label
```

The two shipped packs, [`banking-fraud`](../domain-packs/banking-fraud/neburyx.yaml) and [`insurance-claims`](../domain-packs/insurance-claims/neburyx.yaml), are each a working mapping you can copy: its README explains [how to start from a pack](../domain-packs/README.md#start-from-a-pack). A pack holds no code, and the same image serves every pack.

## Saved investigations when a mapping changes

A saved investigation is tied to its source, not to a mapping version, so editing the mapping does not break saved work. When an investigation is opened and the mapping has changed since it was saved, a banner says so and each change is handled:

- An entity or relationship type that is no longer mapped shows as “No longer mapped”.
- A saved property filter names the entity type or relationship type it applies to, so two types with a property of one name keep separate filters. A filter on a property that is no longer mapped, or no longer filterable, is dropped and listed in the banner as `<type>.<property>`. A filter on a field that is now a `pii` field is dropped too and listed as "now a sensitive field". A filter whose kind the mapping now declares differently is dropped and listed as "the kind of value changed". A filter on a `pii` field is never saved in the first place.
- Rolling back to an image from before property filters were saved on their type: the older image cannot open a saved investigation that holds such a filter, so clear the property filters on the newer image before rolling back, or return to the newer image to open it (an investigation with no property filter is unaffected), as for `kinds`.
- A field newly marked `pii` is masked under the current setting, never the setting at the time of saving. The banner names the field only when a saved filter on it was dropped, because the previous mapping is not kept; otherwise it says “Some fields are newly sensitive and are shown masked.”

The next autosave records the current mapping. A source ID that is pointed at a different database is a different case, handled by the operator; see the install guide.

## Where to go next

- [Domain packs](../domain-packs/README.md): two working mappings, and the depth on keyed identifiers, links, paging and degree counts.
- [Run it locally](run-locally.md): run the app against your own graph database.
