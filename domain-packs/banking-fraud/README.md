# Banking fraud pack

A mapping for a synthetic graph of bank accounts and the things that connect them. It is the first pack and shows most of what a mapping can say.

- **Source:** `banking-demo`, flagged synthetic. It expects a graph at `bolt://demo-banking-graph:7687`, database `neo4j`, with the user and password in the environment variables `DEMO_NEO4J_USER` and `DEMO_NEO4J_PASSWORD`.
- **Case reference:** a case is called a *Referral*.
- **Entity types (6):** accounts, customers, devices, IP addresses, transactions and merchants. Holder names, dates of birth and phone numbers are marked `pii`.
- **Relationships:** account activity on a device or an address is stored with an event identifier, a time and a source record (with a link template); customer-to-account, account-to-account and merchant links are aggregate types.
- **Derived rules:** accounts that share a device, and accounts that share an address, each with a property that stops shared devices and networks from linking people.

| Preset | Template | What it asks |
|---|---|---|
| Shared devices | `shared-attribute` | Which accounts use the same device as this account |
| Shared addresses | `shared-attribute` | Which accounts connect from the same address as this account |
| Connected accounts | `linked-entities` | Which accounts this account has transferred to |

**Typology text for the AI.** `ask/typologies.md` lists the shapes of money movement that the AI case summary and the assistant's answer from the view may describe, as structures and never as findings. It is part of the pack's Ask folder, so it is used wherever the source's Ask folder is the pack's, and the operator's own file (`NEBURYX_SUMMARY_TYPOLOGY_FILE`, `NEBURYX_ASSISTANT_TYPOLOGY_FILE`, absolute paths, see [the AI preview](../../docs/ai-preview.md)) replaces it; a pack with no such file, such as `insurance-claims`, gives the AI no typology section.

**AML typologies.** The pack also ships four built-in definitions, listed under "Built-in · AML typologies": Fan-out, Fan-in, Cycles and Rapid pass-through (see [the AML typologies](../../docs/aml-typologies.md)). `TRANSFERRED_TO` carries a time (`transferredAt`), and the demo data holds the accounts each typology finds: `AC-0007000` sends to twelve accounts, twelve send to `AC-0007100`, `AC-0007200` is on a cycle of three, and `AC-0007300` starts a rapid pass-through chain (its second transfer within a day; `AC-0007310` and `AC-0007320` are the misses: the second transfer is earlier, or later than a day).

Each preset gives its parameters a label ("Starting account"). To adapt the pack to your own graph, follow [Start from a pack](../README.md#start-from-a-pack).

**Roles for analysis.** `account` carries `analysis_role: actor`, and `device` and `ip_address` carry `analysis_role: identifier`, so the Assistant offers `shared_identifiers`: it finds accounts that hold the same device or the same network address node. No identifier names an `identifier_value_property`, because the value of each is its stable ID (one node per value), so the tool groups by shared node only. Two accounts of one customer on one device form a group, which is normal. A device or address on the stop list of the derived rules (`isShared`) is left out and counted, as patterns leave it out.

`flow_summary` is not offered: no relationship of this pack carries a per-movement amount and time with stable IDs. A transfer (`TRANSFERRED_TO`) has a time but no amount and no stable ID, and the amount is a property of the `transaction` entity type, which has no time. An operator whose source has one adds an `analysis` block to that relationship type, or an `intermediary` whose two legs have stable IDs, in their own mapping (see [Roles for analysis](../../docs/mapping-guide.md#roles-for-analysis)). An operator who removes the roles removes `identifier_value_property` with them.

**Screening roles.** `customer` carries a `screening` block: its `fullName` is a name and its `phone` an identifier of kind `phone`, the properties screening compares against the operator's lists (see [Screening roles](../../docs/mapping-guide.md#screening-roles)). An operator copies the pack and changes the kind to the one their lists use.

**Demo data.** `demo.yaml` describes the synthetic demo graph of this pack: customers, accounts, devices, addresses, transactions and merchants, with three supernodes (of 1,000, 10,000 and 100,000 neighbors), rings of accounts that share a device and an address, devices on the stop list, and some missing timestamps. `tools/demo-graph` builds it into a demo database; see its README. The dates of the data are relative to the day the graph is built (the definition states the `reference_date` its ranges were written for; `--build-date` sets the day, and the default is today in UTC), so a question about the last days finds data: the devices of every ring were last seen in the five days before the build day, and the first ring account initiated ten transactions in the twenty days before it. The answers about the last 7, 30 and 90 days hold for a few days after a start; a restart builds the graph again for the new day, which moves the window.

**Demo cases.** `cases.yaml` holds six scripted cases with known answers for the default seed: a ring of six accounts on one device and one address, a device on the stop list with 1,000 accounts, an address on the stop list with 10,000 accounts, a merchant with 100,000 payments, repeated payments from the first ring account to the second, and one account that transferred to two accounts. It also holds the preset investigation, which starts at one of the ring's accounts.

## Ask

The `ask/` folder holds what Ask knows about this pack's source: `classification.md` (the text the model reads, with [the reply form](../../docs/ai-preview.md#the-reply-form)) and `intents.json` (one intent for each demo question, as a built-in template with its values fixed, and one query that finds a person by full name). Copy it as it is to `config/ask/banking-demo/` of an install (the folder is named by the source id; see [the AI preview](../../docs/ai-preview.md#the-ask-folder)). `questions.yaml` lists the demo questions as a person types them, each with the intent and the entities Ask should find, or `refuse`. The JSON is data, not code.
