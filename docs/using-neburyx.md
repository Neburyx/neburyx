# Using Neburyx

What a person sees and can do in the app, and what each part needs from whoever runs it. To follow one investigation step by step on made-up data, use [Try Neburyx on demo data](try-with-demo-data.md). For a task-by-task walk through the app, with pictures, read [the user guide](guide/index.md). To set the app up, see [Install](install.md); to switch the AI features on, see [Switch the AI features on](ai-preview.md).

This page is background. You do not need it to install or start the app. Read it when you want to know what a screen does.

**Words used here.** A **source** is one graph database the operator named. The **mapping** is the file that tells Neburyx which labels, relationship types and properties of that database to show. The **gate** is the one checked path every read takes (it validates, authorizes, bounds, redacts and records the read). A **domain pack** is a ready-made mapping for one kind of data. An **investigation** is a saved view of one network around one entity, and it belongs to one source. The **operator** is whoever runs the install.

The app reads one source at a time. Neburyx never writes to the source.

Where [sign-in](identity.md) is on, what a person can do depends on their role. A Viewer can search, explore and run patterns, but cannot save or change an investigation, a view or a pattern, export, use evidence packs, or use Ask, Summarize, the Assistant or Look for me.

## The pages

The sidebar lists **Home**, **Investigations**, **Assistant**, **Patterns** and **Sources**. The **Help** menu holds **Take the tour**, **Keyboard shortcuts** and links to the documentation and the page that tries Neburyx on demo data. In a release image these links, and the first-run page's link to the install guide, open the documents of that release; a build from source opens `main`.

- **Home** starts a search. On a fresh install it shows the first-run page instead, and in the demo environment its **Open demo case** button opens the demo investigation. The first-run page also shows while your only source is marked synthetic and you have no investigation; the search page, at `/search` on the same address, is always there, and it starts an investigation from a result.
- **Investigations** lists your investigations with the source, the last edit (UTC) and the number of entities and relationships. A row's actions menu offers **Open**, **Rename**, **Close**, **Reopen**, **Archive** and **Delete**, depending on the investigation's status. A deleted investigation can be restored for the number of days the operator set ([retention](configuration.md#retention)). With sign-in on, an Administrator also has **Oversight (Administrator)**, which lists everyone's investigations on the sources granted to them. Opening another person's is read-only, does not show the owner's notes, and is recorded in the audit log.
- **Sources** shows the health of each configured source and what its last check found, including whether the login could be shown to be read-only (`Privileges inspected`, `Write probe, rolled back` or `Not verified`). It never edits a source. **Read-only messages.** The header of an investigation says **read-only**: that means Neburyx only reads, and it is always shown. The evidence panel gives the state of the check of the *login*, the same as this page: **Source is read-only · privileges inspected** or **· write probe, rolled back** when a check showed it, **Source login can write** when the login can, and **Source read-only: not verified** when no check could prove that the login cannot write. That is normal on Neo4j Community, which cannot list privileges. To get a proof, give Neburyx a login that can only read: [A login that can only read](install.md#a-login-that-can-only-read).
- **Patterns** and **Assistant** are described below.

## Search and open an investigation

Choose a source, type an ID or a value and press **Search**. Only the configured, indexed properties of the mapping are searched, and the search never changes your graph. The results come in groups: **Exact ID match**, related records that reference the ID, matches that start with the text and, where the mapping has them, evidence records. **Open in graph** starts an investigation on the entity; **View evidence** shows the records behind a hit. While personal data is masked, matches that start with the text are not searched.

## Read and expand the graph

The graph starts with the entity you opened. Nothing else loads until you choose it.

- **Expand.** Select an entity and choose **Expand neighbors** from its right-click menu, or press `e`. Two other items in the same menu sound alike:
  - **Expand by neighbor type** shows a checklist of the neighbor types. Tick the ones you want and press the button, for example **Expand 1 type (up to 25 each)**. It loads the first 25 of each type.
  - **Expand with filters…** opens the **Expand relationships** panel. There you can narrow, rank and page the expansion by the properties the mapping declares as filterable and sortable ([filtered expansion](filtered-expansion.md)), and set the time window.
- **Pages and counts.** A high-degree entity is paged: Neburyx loads a page of at most 25 and says how many neighbors it has and how it counted them (`exact`, `estimated`, `lower bound` or `unknown`); it never fetches an unbounded neighborhood.
- **The 7-day window.** An expansion from the right-click menu reads, for each relationship type that the mapping gives an observed time, only the relationships observed in the last 7 days; a type with no observed time is not limited. So an entity with 1,000 neighbors in all may load only a few. The line under the graph says so, for example `9 shown · ≥ 992 not yet retrieved (lower bound · …)`. To read all time, use **Expand with filters…** and choose **All time** in the window field.
- **The Heavy operation bar.** Before it loads a very large page, the app may show a bar named **Heavy operation** with a count such as `Estimated 1,000 matches · warning threshold 500`. It counts all time, even when the window will load fewer. Choose **Continue with 25** to load one page, **Refine filters** to narrow it first, or **Dismiss** to load nothing.
- **Collapse, focus, pin, hide.** The same menu holds **Collapse**, **Focus neighborhood**, **Pin position**, **Hide from view** and **Open source record** (where the mapping sets a link). The canvas menu holds **Fit to view**, **Select all**, **Invert selection**, **Show hidden entities**, **Layout** and **Show legend**. The tools are Select (`v`), Pan (`h`) and Box select (`b`). The canvas can be walked from the keyboard, and **Keyboard shortcuts** in the Help menu lists every key.
- **Solid and dashed lines.** A solid line is a relationship stored in the source; a dashed line is derived by a rule in the mapping. **Why is this relationship here?** opens the **Relationship evidence** panel with the source records that support a stored relationship, or the rule and the records behind a derived one. For a relationship the source holds no record of, it says so.
- **Mask sensitive values.** A switch in the inspector hides the properties the mapping marks `pii`, in the graph and in what the AI features show; changing it clears an open Ask answer or summary draft, and you ask again. With [sign-in](identity.md) on, the switch starts on for everyone, and only an Administrator, on a source they are granted, or an Investigator with the [sensitive-properties grant](grants.md#the-sensitive-properties-grant) on it can turn it off; each time they do is recorded.
- **Look up outside.** Where the operator has named a destination ([external lookup](external-lookup.md)), **Look up outside…** shows exactly what would be sent and where, and sends nothing until you confirm. Without a destination the item says **Not set up**. A Viewer cannot look up outside: the item is greyed and says so.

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

**Take the tour** in the Help menu shows four short steps: start with an entity, read the network, right-click for actions, and keep your work. It starts on **Home** at the search box. It also starts by itself the first time you open Home. Where a demo source exists, it then opens the demo case for you. Without a case it waits and says `The tour continues when you open an investigation.` **Skip tour** ends it.

## The AI features

Ask, Summarize and the Assistant are off until the operator gives the API an AI provider key, and each of them says in the app when it is not available. What each needs is in [Switch the AI features on](ai-preview.md#first-run-with-one-anthropic-key). None of them writes a query: Ask maps a question to one of the intents in the operator's Ask folder, and every answer cites the elements it rests on.

- **Ask** opens a panel beside the canvas. Type a question and press **Send**. Ask picks one of the question types the source offers, shows what it understood and the values it took from your question, runs it through the same gate as every other read, and shows the result with a count and its quality. **Add to graph** draws what the result lists. A question Ask cannot answer gets a card with a fixed sentence for the cause, and the manual tools beneath it.
- **Summarize** drafts short, neutral sentences about the elements in view, each citing the elements it rests on; a sentence without a valid citation is removed. A draft says that it is not a finding. **Copy to notes** stores the sentences as AI notes of the view; **Include AI case summary** is an option in the export dialog. It needs a token key in addition to the provider key.
- **Assistant** answers in a chat, in a panel beside the canvas or on its own page, about the investigation in view. Every sentence cites the elements it rests on, a table or a list can be the answer, and the chat is kept as a thread of the investigation until you press **Clear chat**. It refuses to give a verdict (guilt, intent, risk) and says what it can and cannot judge.
- **Look for me** (the agent) runs a fixed set of checks on what is loaded and on the source around it, then ranks what stands out as leads, each of which can be added to the canvas. No model is used for the run, so it needs no provider key; every read is bounded and read-only. The run line reads like `6 of 7 phases ran · partial`. **Partial** means the run reached its leads but some phases did not run or did not finish. The **Checked** list under the leads shows which phases ran, so you know what the leads rest on. Run it again to retry.

## If something does not work

| What you see | What to do |
|---|---|
| The first-run page says `No source connected` | Connect your Neo4j: [Install](install.md#connect-your-neo4j). |
| A search finds nothing | Search a value of a property the mapping indexes. Only those are searched. While personal data is masked, text that only starts like a value is not searched. |
| An expansion loads fewer neighbors than the count says | The 7-day window applies. Use **Expand with filters…** and choose **All time**. |
| **Heavy operation** appears | Choose **Continue with 25**, or **Refine filters**. |
| **Not verified** on Sources | The login could not be proved read-only. Neburyx still only reads. See the note under **The pages**. |
| **Look for me** ends `partial` | Read the **Checked** list, then run it again. |
| Ask, Summarize or the Assistant say they are not available | The operator has not set an AI provider key, has switched the feature off, or (for Summarize) has not made its token key: [Switch the AI features on](ai-preview.md). **Look for me** does not need a key. |
| **Create evidence pack** says packs are not available | They need two operator settings: [evidence packs](evidence-packs.md). |

## What Neburyx does not do

- It does not write to your graph database. It reads with the login the operator gave it, and `test-source` reports whether that login could be shown to be read-only.
- It does not run a query you type, and no model writes a query. Reads come from built-in templates and from read-only, parameterised queries in the `intents.json` of the operator's Ask folder; they run through one gate and values reach the database only as parameters.
- It does not combine sources: an investigation reads one source.
- It does not guess a number. Every count says whether it is exact, estimated, a lower bound or unknown.
- It does not give a verdict. A summary or an answer states what the elements show with citations, and refuses to say that someone is guilty or what they intended.
- It does not sign anyone in unless the operator turns [sign-in](identity.md) on, and a person then reads a source only with a grant for it ([grants](grants.md)); the properties the mapping marks `pii` are masked for every role until a person who may [turn masking off](grants.md#the-sensitive-properties-grant) does so. A role hides nothing else in a source, unless a `hidden_types` rule of the mapping file names entity types or relationship types to hide from it.
- A saved investigation or an export is not evidence. Only an evidence pack is signed, and it is a point-in-time record, not a legal archive.
