# Neburyx user guide

This guide is for the person who investigates: a fraud, special investigations unit (SIU) or risk analyst who has Neburyx running and a graph database to look at. It tells you what you can do and how, one task at a time, with pictures.

Every picture is taken from the real app on the made-up demo data that Neburyx ships. **The data is synthetic.** Every name, account, device and record in this guide is invented, so you can follow along without touching anything real. The counts, labels and limits you see are the app's real behaviour on that data.

## What Neburyx is

Neburyx is a workbench for looking at a graph. You start from one thing you already know, such as an account number, a device or a referral. Neburyx draws the small network around it, tells you how each link is known, and helps you decide where to look next. When you are done, you save what you found or export it.

It runs on top of the graph database your organisation already has. It does not copy your graph and it does not replace it.

## What Neburyx is not, and what it promises

A few promises hold on every screen. They are why you can trust what you see, and why some things work differently from other tools.

- **It only reads.** Neburyx never writes to your graph database. The header of every investigation says **read-only**.
- **One investigation, one source.** An investigation reads one source. Neburyx never silently mixes two.
- **Nothing is drawn until you choose it.** A new investigation draws one item. You decide what to open next. Neburyx may read counts and previews so it can tell you what is left, but it never fetches a whole neighborhood: a busy item is loaded one page at a time.
- **Every number says how sure it is.** A count is labelled **exact**, **estimated**, **lower bound** (at least this many) or **unknown**. Neburyx does not guess and show the guess as a fact.
- **Every link can be explained.** You can ask why a relationship is there and see the source records behind it, or the rule that derived it, where the source holds them. When it holds none, the app says so.
- **You never type a query.** There is no query box. Neburyx reads through built-in questions and through read-only questions that your operator wrote down for your data. Where an AI feature is switched on, it chooses among those questions and never writes one.
- **It does not judge.** Neburyx shows what the data holds and where it came from. Whether it is fraud is your call.

## The words used here

- A **source** is one graph database that your operator connected to Neburyx.
- An **entity** is one thing on the canvas: an account, a device, a payment. A **relationship** is a line between two entities.
- The **canvas** is the picture of the network. The **inspector** is the panel on the right that explains what you select.
- An **investigation** is your work on one source: what is on the canvas, your filters and your notes.
- A **property** is a field on an entity or a relationship, such as an account's status.
- The **mapping** is the file that tells Neburyx which kinds of entity, relationship and property of your graph database to show. The **gate** is the one checked path that every read of your graph database takes.
- The **operator** is the person who installed Neburyx and connected the source. Some things in this guide are settings only the operator can change, and the guide says so.

## Map of the guide

Read it in order the first time. Later, jump to the page you need.

1. [First run and the tour](first-run-and-tour.md): what you see the first time you open the app, and how to get a guided tour.
2. [Find and open a starting point](find-a-starting-point.md): search, and the groups a search gives you.
3. [Read the canvas](read-the-canvas.md): what the items, lines, counts, badges and panels mean.
4. [Expand safely](expand-safely.md): load more of the network a page at a time, on busy items too.
5. [Evidence, and what "not verified" means](evidence.md): see why a link is there, and what the read-only label does and does not prove.
6. [Find connections](find-connections.md): groups that share a device, paths between two items, the built-in patterns, and **Look for me**.
7. [Save, reopen and export](save-reopen-export.md): keep your work and share a view.
8. [Ask and the assistant (optional)](ask-and-the-assistant.md): the AI features, what they need and what they do.
9. [The Help menu and keyboard shortcuts](help-and-shortcuts.md).
10. [Common questions and limits](questions-and-limits.md): what Neburyx cannot do, and what to try when something looks wrong.

## Follow along with the demo data

If you want to click along, the quickest way is [Try Neburyx on demo data](../try-with-demo-data.md). Choose the **banking** pack when it asks. It loads a throwaway Neo4j with the banking demo data and points Neburyx at it. The examples in this guide use that data and the same names: the account `AC-0000050`, the device `DV-000010`, the busy device `DV-000000`.

Because the demo data stamps its dates relative to the day you load it, a figure here (such as "14 entities") can differ from yours by a little, and after a few days the default 7-day expansion loads fewer relationships. If that happens, choose **All time** when you expand ([Expand safely](expand-safely.md#expand-with-filters)), or load the demo data again as [Try Neburyx on demo data](../try-with-demo-data.md) describes. The shape of what you see will match.

## Other pages that go deeper

This guide is the friendly path. For detail, these pages go further:

- [Using Neburyx](../using-neburyx.md): the same features in reference form, with what each needs from the operator.
- [Install](../install.md) and [Try with demo data](../try-with-demo-data.md): get the app running.
- [Switch the AI features on](../ai-preview.md): for the operator.
- [Filtered expansion](../filtered-expansion.md), [Layouts](../layouts.md), [Evidence packs](../evidence-packs.md) and [Mapping guide](../mapping-guide.md): the details behind the screens.
