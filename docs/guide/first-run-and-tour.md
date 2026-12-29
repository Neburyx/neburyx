# First run and the tour

This page walks you through the first minute: what the app shows when you open it, how to check that your source is healthy, and how to take the built-in tour.

The examples use the demo data. If you have not loaded it yet, see [Try Neburyx on demo data](../try-with-demo-data.md). To install Neburyx and connect your own graph database, see [Install](../install.md).

## Open the app

Open Neburyx in your browser. A default install answers at `http://127.0.0.1:8080`. Your operator may have given you another address.

On the very first visit, with the demo source connected, no source of your own and no investigations yet, you land on the first-run page of **Home**. (If a source of your own is connected, Home shows the dashboard described [below](#home-once-you-have-started-work) instead.)

![The first-run Home page. The page is titled Investigations and says No investigations yet. There is a search box with a Search button, a line that says the search covers only configured, indexed properties in banking-demo, and a Connect your Neo4j button. The sidebar on the left lists Home, Investigations, Assistant, Patterns and Sources.](../images/guide/home-first-run.png)

Three things are worth knowing about this page:

- **The sidebar** lists the five places you can go: **Home**, **Investigations**, **Assistant**, **Patterns** and **Sources**. On **Home**, **Help** is at the bottom of the sidebar. The line under it, for example `banking-demo · read-only · connected`, is the health of your source at a glance.
- **The search box** is where you start. [The next page](find-a-starting-point.md) covers it.
- **The words "No source of your own connected"** appear because the demo source is marked as synthetic, and Neburyx does not count a synthetic source as your own. They go away once you connect a source of your own. Nothing is wrong.

If the page instead says **No source connected**, Neburyx has no graph database to read yet. That is the operator's step: see [Connect your Neo4j](../install.md#connect-your-neo4j).

## Check that the source is healthy

Choose **Sources** in the sidebar.

![The Sources page. The banking-demo source is shown as Connected and Read-only. A table lists the last test time, the Neo4j version, Read-only verified: Not verified, and the mapping summary: 6 entity types, 6 relationship types, 2 derived rules. Below is the mapping, shown as read-only YAML and labelled not a query.](../images/guide/sources-page.png)

The page lists each source Neburyx can read, with:

- **Connected** or not, and **Read-only**. The second tag means Neburyx only reads. It is always shown.
- **Last test**, the database version, and **Test source**, which checks the connection again.
- **Read-only verified**. This one needs a closer look, and [Evidence](evidence.md#what-read-only-verified-and-not-verified-mean) explains it. On the demo data it says **Not verified**, which is expected.
- **Mapping valid**: how many kinds of entity and relationship Neburyx reads from this source, and how many rules derive extra links.
- A **mapping example**: the mapping is the file that tells Neburyx how to read your graph, and the page shows it for reference. It is not editable here and it is not a query. Your operator edits it as a file.

The Sources page never changes a source. It only shows its health.

## Home once you have started work

As soon as you open your first investigation, Home changes from the first-run page into a small dashboard:

![The Home dashboard after some work. It shows the search box and an Open a deep link link, three tiles (Investigations, Saved views, Patterns), and a Recent list of investigations, each tagged Unsaved or Saved with the time.](../images/guide/home-with-investigations.png)

From top to bottom: the search box, with **Open a deep link** under it; counts of your investigations, your saved views and the general patterns you can start from (three here; the Patterns page also holds the AML ones, see [Find connections](find-connections.md#patterns)); and **Recent**, your latest investigations (choose one to reopen it). Further down are **Start from a pattern** and **Source health**.

## Take the tour

The tour is four short steps, and you can take it whenever you like.

1. Go to **Home**. Choose **Help** at the bottom of the sidebar, then **Take the tour**.
2. Step 1 of 4, **Start with an entity**, points at the search box.

   ![Step 1 of 4 of the guided tour, Start with an entity, shown on Home next to the search box. The text says to search an ID, a name or a referral number, that only indexed properties are searched, and that the graph is never changed. There are Skip tour and Next buttons.](../images/guide/tour-first-step.png)

3. Choose **Next**. With the demo data, the tour may open the demo case for you. If it does not, it pauses and says `The tour continues when you open an investigation.` Open one, for example by searching `AC-0000050` and choosing **Open in graph**, or by choosing an investigation under **Recent**.
4. Step 2, **Read the network**, appears on the canvas.

   ![Step 2 of 4 of the tour, Read the network, shown on the canvas. The text explains that counts say how much is loaded and how much is not retrieved yet, and that solid lines come from your graph while dashed lines are derived by a rule. It points at the count lines at the top left.](../images/guide/tour-second-step.png)

5. The last two steps are **Right-click for actions** and **Keep your work**; the last one ends with **Done**. **Skip tour** ends it at any step.

The tour may also start by itself the first time you open the regular Home page, if you have not turned it off before.

## Where to go next

[Find and open a starting point](find-a-starting-point.md).
