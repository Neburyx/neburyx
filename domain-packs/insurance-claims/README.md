# Insurance claims pack

A deliberately small mapping for a synthetic graph of insurance claims. It shows the same image serving an unrelated domain with no code change.

- **Source:** `insurance-demo`, flagged synthetic. It expects a graph at `bolt://demo-insurance-graph:7687`, database `neo4j`, with the user and password in the environment variables `DEMO_NEO4J_USER` and `DEMO_NEO4J_PASSWORD`.
- **Case reference:** a case is called a *Claim no.*
- **Entity types (7):** claims, policies, claimants, vehicles, repairers, addresses and phones. Claimant names and dates of birth are marked `pii`. A claim has a link to its source record.
- **Derived rule:** claimants who share a phone number, with a property that stops shared numbers from linking people.

| Preset | Template | What it asks |
|---|---|---|
| Shared addresses | `shared-attribute` | Which claimants live at the same address as this claimant |
| Claims by claimant | `linked-entities` | Which claims this claimant has filed |

Each preset gives its parameters a label ("Starting claimant").

**Roles for analysis.** `claimant` carries `analysis_role: actor`, and `address` and `phone` carry `analysis_role: identifier`, so the Assistant offers `shared_identifiers`: it finds claimants who hold the same address or phone node, and claimants whose addresses have the same `line1` (`address` names `identifier_value_property: line1`). Values are compared on `line1` only: on real data the same street line in two cities would be grouped, so an operator whose source holds a full or normalised address names that property instead. `phone` names no value property, because its value is its stable ID. A phone on the stop list of the derived rule (`isShared`) is left out and counted, as patterns leave it out.

`flow_summary` is not offered: no relationship of this pack carries a per-movement amount and time with stable IDs (no relationship carries money). An operator whose source has one adds an `analysis` block to that relationship type, or an `intermediary` whose two legs have stable IDs, in their own mapping (see [Roles for analysis](../../docs/mapping-guide.md#roles-for-analysis)). An operator who removes the roles removes `identifier_value_property` with them.

**Screening roles.** `claimant` carries a `screening` block: its `fullName` is a name. `phone` carries one: its `number` is an identifier of kind `phone`, the properties screening compares against the operator's lists (see [Screening roles](../../docs/mapping-guide.md#screening-roles)). An operator copies the pack and changes the kind to the one their lists use.

**Demo data.** `demo.yaml` describes the synthetic demo graph of this pack, built by `tools/demo-graph`: rings of claimants that share a phone or an address, a phone on the stop list, duplicated addresses (the same street and city under different IDs) and some missing timestamps. The graph has no supernode: no record has more than 100 neighbors. The dates of the data are relative to the day the graph is built (the definition states the `reference_date` its ranges were written for; `--build-date` sets the day, and the default is today in UTC). The answers about the last 7, 30 and 90 days hold for a few days after a start; a restart builds the graph again for the new day, which moves the window.

To adapt the pack to your own graph, follow [Start from a pack](../README.md#start-from-a-pack).

**Demo cases.** `cases.yaml` holds six scripted cases with known answers for the default seed: four claimants who share one phone, and the phone on the stop list that thirty claimants share; four claimants at one address; a claimant at an address nobody else shares; two address nodes with the same street and city and no claimant in common; one claimant who filed three claims; and one claimant who filed no claim. It also holds the preset investigation, which starts at one of those claimants.

## Ask

The `ask/` folder holds what Ask knows about this pack's source: `classification.md` (the text the model reads, with [the reply form](../../docs/ai-preview.md#the-reply-form)) and `intents.json` (one intent for each demo question, as a built-in template with its values fixed, and one query that finds a person by full name). Copy it as it is to `config/ask/insurance-demo/` of an install (the folder is named by the source id; see [the AI preview](../../docs/ai-preview.md#the-ask-folder)). `questions.yaml` lists the demo questions as a person types them, each with the intent and the entities Ask should find, or `refuse`. The JSON is data, not code.
