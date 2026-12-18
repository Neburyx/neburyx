# Using Neburyx

What a person sees and can do in the app, and what each part needs from whoever runs it. To open the demo case and follow one investigation step by step, use the [Quickstart](../README.md#quickstart). To set the app up, see [Install](install.md); to switch the AI features on, see [Switch the AI features on](ai-preview.md).

The app reads one source at a time. A source is one Neo4j database that the operator named in the mapping file; Neburyx never writes to it, and an investigation belongs to one source.

## The pages

The sidebar lists **Home**, **Investigations**, **Assistant**, **Patterns** and **Sources**. The **Help** menu holds **Take the tour**, **Keyboard shortcuts** and links to the documentation and the Quickstart.

- **Home** starts a search. On a fresh install it shows the first-run page instead, and in the demo environment its **Open demo case** button opens the demo investigation.
- **Investigations** lists your investigations with the source, the last edit (UTC) and the number of entities and relationships. A row's actions menu offers **Open**, **Rename**, **Close**, **Reopen**, **Archive** and **Delete**, depending on the investigation's status. A deleted investigation can be restored for the number of days the operator set ([retention](configuration.md#retention)).
- **Sources** shows the health of each configured source and what its last check found, including whether the login could be shown to be read-only (`Privileges inspected`, `Write probe, rolled back` or `Not verified`). It never edits a source.
- **Patterns** and **Assistant** are described below.

## Search and open an investigation

Choose a source, type an ID or a value and press **Search**. Only the configured, indexed properties of the mapping are searched, and the search never changes your graph. The results come in groups: **Exact ID match**, related records that reference the ID, matches that start with the text and, where the mapping has them, evidence records. **Open in graph** starts an investigation on the entity; **View evidence** shows the records behind a hit. While personal data is masked, matches that start with the text are not searched.

## Read and expand the graph

The graph starts with the entity you opened. Nothing else loads until you choose it.

- **Expand.** Select an entity and choose **Expand neighbors** from its right-click menu, or press `e`. **Expand by neighbor type** lets you choose which neighbors to load, and the form can narrow, rank and page the expansion by the properties the mapping declares as filterable and sortable ([filtered expansion](filtered-expansion.md)). A high-degree entity is paged: Neburyx loads a page and says how many neighbors it has and how it counted them (`exact`, `estimated`, `lower bound` or `unknown`); it never loads a full neighborhood.
- **Collapse, focus, pin, hide.** The same menu holds **Collapse**, **Focus neighborhood**, **Pin position**, **Hide from view** and **Open source record** (where the mapping sets a link). The canvas menu holds **Fit to view**, **Select all**, **Invert selection**, **Show hidden entities**, **Layout** and **Show legend**. The tools are Select (`v`), Pan (`h`) and Box select (`b`). The canvas can be walked from the keyboard, and **Keyboard shortcuts** in the Help menu lists every key.
- **Solid and dashed lines.** A solid line is a relationship stored in the source; a dashed line is derived by a rule in the mapping. **Why is this relationship here?** opens the **Relationship evidence** panel with the source records that support a stored relationship, or the rule and the records behind a derived one. For a relationship the source holds no record of, it says so.
- **Mask sensitive values.** A switch in the inspector hides the properties the mapping marks `pii`, in the graph and in what the AI features show; changing it clears an open Ask answer or summary draft, and you ask again.
- **Look up outside.** Where the operator has named a destination ([external lookup](external-lookup.md)), **Look up outside…** shows exactly what would be sent and where, and sends nothing until you confirm. Without a destination the item says **Not set up**.

## Filters and grouping

**Filters** narrows what is drawn, without loading or removing anything: by entity type, relationship type, a time window and, where the mapping lists them, property values. Property filters apply to loaded items only.

**Group** (the panel titled **Group loaded nodes**) rearranges what is loaded by entity type, by a property, or by connected component, and can collapse each group. Nothing new is fetched, its counts are loaded items and not source totals, and the groups are saved with the view.

## Table and compare

The **Table** lists the loaded entities and relationships in tabs, synced with the graph, and **Copy IDs** copies the stable IDs of the rows you select. **Compare** puts two to five entities, or two to five relationships, side by side, with **Differences only** and **Copy table**; a property that is masked, cut or not mapped says so instead of showing a value.

## Find paths

**Paths** is a bounded path search between two entities: choose **From** and **To**, the maximum hops, the direction (**Either**, **Out** or **In**), the result cap and the relationship types to allow, then **Find paths**. The hops and the cap cannot exceed what the mapping allows for the source (`max_hops`, `path_results_cap` and `max_page`). **Add to graph** draws a path you choose. A result that hit a limit says so.

## Save, restore and export

- **Save** stores the investigation: which items are shown or hidden, the filters, the positions and the notes. It stores the view, not the data; opening it reads the graph again. **Views** lists named views, which you can rename and restore into your draft.
- **Export** offers **JSON**, **CSV**, a **PNG** picture and an **Evidence pack**. A JSON or CSV file begins with a header that states the source, the time (UTC), that the file is a partial view, how many entities are not yet retrieved and whether masking was on. Exports are partial views, not signed evidence. A file is kept for the number of days the operator set.
- **Evidence pack.** **Create evidence pack** makes a signed zip of what the view shows, read again through your access, with the queries that read it. Packs are listed on the Investigations page under **Evidence packs**, where each can be downloaded and shows whether it is signed. They need two operator settings; without them the app says packs are not available. See [evidence packs](evidence-packs.md), which also describes how `neburyx verify-pack` checks one offline.

## Patterns

**Patterns** lists approved ways to explore under **My patterns**, **Shared with me** and **Built-in**. A saved pattern stores the pattern and its parameters, never query text, and running it applies your own access and limits. The Patterns panel in an investigation builds a pattern from fixed forms: [the pattern definition](pattern-definition.md) lists them and their limits. A pack can ship patterns, such as the banking pack's [AML typologies](aml-typologies.md).

## The tour

**Take the tour** in the Help menu shows four short steps over an open investigation: start with an entity, read the network, right-click for actions, and keep your work. **Skip tour** ends it.

## The AI features

Ask, Summarize and the Assistant are off until the operator gives the API an AI provider key, and each of them says in the app when it is not available. What each needs is in [Switch the AI features on](ai-preview.md#first-run-with-one-anthropic-key). None of them writes a query: Ask maps a question to one of the intents in the operator's Ask folder, and every answer cites the elements it rests on.

- **Ask** opens a panel beside the canvas. Type a question and press **Send**. Ask picks one of the question types the source offers, shows what it understood and the values it took from your question, runs it through the same gate as every other read, and shows the result with a count and its quality. **Add to graph** draws what the result lists. A question Ask cannot answer gets a card with a fixed sentence for the cause, and the manual tools beneath it.
- **Summarize** drafts short, neutral sentences about the elements in view, each citing the elements it rests on; a sentence without a valid citation is removed. A draft says that it is not a finding. **Copy to notes** stores the sentences as AI notes of the view; **Include AI case summary** is an option in the export dialog. It needs a token key in addition to the provider key.
- **Assistant** answers in a chat, in a panel beside the canvas or on its own page, about the investigation in view. Every sentence cites the elements it rests on, a table or a list can be the answer, and the chat is kept as a thread of the investigation until you press **Clear chat**. It refuses to give a verdict (guilt, intent, risk) and says what it can and cannot judge.
- **Look for me** (the agent) runs a fixed set of checks on what is loaded and on the source around it, then ranks what stands out as leads, each of which can be added to the canvas. No model is used for the run, so it needs no provider key; every read is bounded and read-only.

## What Neburyx does not do

- It does not write to your Neo4j. It reads with the login the operator gave it, and `test-source` reports whether that login could be shown to be read-only.
- It does not run a query you type, and no model writes a query. Reads come from built-in templates and from read-only, parameterised queries in the `intents.json` of the operator's Ask folder; they run through one gate and values reach the database only as parameters.
- It does not combine sources: an investigation reads one source.
- It does not guess a number. Every count says whether it is exact, estimated, a lower bound or unknown.
- It does not give a verdict. A summary or an answer states what the elements show with citations, and refuses to say that someone is guilty or what they intended.
- It does not sign anyone in unless the operator turns [sign-in](identity.md) on, and a role does not limit which data a person can read: the three roles can each read every source.
- A saved investigation or an export is not evidence. Only an evidence pack is signed, and it is a point-in-time record, not a legal archive.
