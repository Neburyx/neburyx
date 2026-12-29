# Expand safely

Expanding means loading the items connected to one you already have. It is how you follow a lead. Neburyx lets you expand freely, and it keeps you safe on very busy items: it never loads an unbounded neighborhood, it loads a page at a time, and it tells you what is left.

## Expand one item

Pick the item, then do any one of these:

- Press `e`.
- Right-click the item and choose **Expand neighbors**.
- Choose **Expand** in the inspector.

Neburyx loads the items connected to it and draws them. Here is Account `AC-0000050` right after expanding (the picture on the [previous page](read-the-canvas.md) shows the result). The count lines at the top left update: for example `14 entities · 13 relationships · loaded · exact`.

Right-click an item to see everything you can do with it:

![The right-click menu of Account AC-0000050 open over the canvas. The menu lists Expand neighbors, Expand by neighbor type, Expand with filters, Collapse, Focus neighborhood, Find paths from here, Find paths to, Invert selection, Group by type, Pin position and Hide from view, with their keyboard shortcuts where they have one.](../images/guide/context-menu.png)

| Menu item | What it does |
|---|---|
| **Expand neighbors** (`E`) | Loads a first page of the neighbors of the types the mapping allows (and that any type filter in **Filters** leaves in), up to the page size shown in the panel, 25 by default. An item's own earlier window takes precedence over the **Filters** window. |
| **Expand by neighbor type** | Shows the neighbor types, each with its count and how many are already loaded. Tick the ones you want and press the button, for example **Expand 5 types (up to 25 each)**. It loads the first 25 of each type you ticked. |
| **Expand with filters…** | Opens a panel where you narrow, order and page the expansion. See [below](#expand-with-filters). |
| **Collapse** | Takes back what you loaded around this item. On a lone account that had just been expanded, it returned the canvas to the one account. |
| **Focus neighborhood** (`F`) | Narrows the view to this item and its neighbors, so you can read one part of a busy picture. The count line then says how many items are `outside focus` and offers **Leave focus**. |
| **Find paths from here…** (`⇧P`), **Find paths to…** | Opens the Paths panel with the end filled in. The search runs when you choose **Find paths**. See [Find connections](find-connections.md#find-a-path-between-two-items). |
| **Invert selection**, **Group by type** | Selection and grouping helpers. |
| **Pin position** (`P`) | Keeps the item where it is when the layout moves. |
| **Hide from view** (`⌫`) | Takes the item out of view. Nothing is deleted from your graph. |

Nothing in this menu changes your graph database. Every item loads or arranges what you see.

## The 7-day window

This is the most important thing to know about expanding. **By default, an expansion from the right-click menu loads, for each kind of relationship that has an observed time, only relationships seen in the last 7 days.** A kind of relationship with no observed time in the mapping is not limited.

That is why a count can be larger than what you load. The account `AC-0000050` has 15 relationships in the source. After **Expand neighbors**, 13 are on the canvas, and the rest are marked as not yet retrieved:

```text
14 shown · ≥ 2 not yet retrieved (lower bound · 13 entities not yet counted)
```

The grouped items show it too. They count relationship ends by neighbor type: `Transaction 10 / 11` means 10 of the 11 are loaded. In this demo data each relationship leads to a different transaction, so that is 10 of 11 transactions. In this demo data the one that is not loaded is older than the window, and **All time** loads it.

To read further back, use **Expand with filters…** and set the time window to **All time**. In the demo data that adds two more items to this account's picture.

The window uses whole days in UTC. A relationship that should have an observed time but has none, or an unusable one, is not loaded by a time-limited expansion. If you have chosen a window for an item before, that choice is kept for it. Otherwise, if you have set a time window in the **Filters** panel, expansions start from that one instead of 7 days. A chain of pages keeps the settings it started with, and and the entity type and relationship type choices of **Filters** narrow expansions too. If an expansion loads less than you expect, check the window, the filters and whether there is a next page.

## Expand with filters

Right-click an item and choose **Expand with filters…** (the `···` menu in the inspector also offers it). The **Expand relationships** panel opens with these controls:

- **Relationship type**: all of them, or one.
- **Neighbor types**: tick the kinds of neighbor you want. Each shows its count and how sure that count is.
- **Time window · UTC**: **Last 7 days** (the default), **Last 30 days**, **Last 90 days**, **Last 365 days**, **All time**, a number of days you choose, or exact dates.
- **Rank by**: for example **Most recent**, which loads the newest first.
- **Filters**: narrow by a property, where your mapping allows it for that type.
- **Page size per type**: how many to load for each type. The default is 25, and your operator can set another default for the source.

Then choose the button, for example **Load 25 per type**. The details are in [Filtered expansion](../filtered-expansion.md).

## A busy item: supernodes, pages and counts

Some items are connected to very many others. A shared device used by hundreds of accounts is the classic case. Neburyx calls such an item a **supernode**, and it will not load all of it at once.

In the demo data, `DV-000000` is a device used by 40 accounts. Open it (search `DV-000000`, choose **Open in graph**), select it, and right-click it to choose **Expand with filters…**:

![The Expand relationships panel for Device DV-000000, open beside a canvas that holds only that device. The panel offers a relationship type, the neighbor type Account with a count of 40, exact, a Time window of Last 7 days, a Rank by of Most recent, and a Page size per type of 25 with a Load 25 per type button. At the bottom it says DEVICE, SUPERNODE, Total degree 40, exact, 0 loaded, 40 not loaded. A grouped item above the device reads Account 0 / 40.](../images/guide/hub-expand-with-filters.png)

Before it loads anything, Neburyx has already told you the truth: `Total degree 40 · exact`, and `0 loaded · 40 not loaded`. The grouped item above the device reads `Account 0 / 40`.

Choose **Load 25 per type**:

![The canvas after loading the first page of Device DV-000000. Twenty-five accounts surround the device, joined by USES_DEVICE lines. A grouped item at the top reads Account 25 / 40 and is joined to the device by a dashed line. The count at the top left says 26 entities, 25 relationships, loaded, exact; and 26 shown, at least 15 not yet retrieved, lower bound.](../images/guide/hub-first-page.png)

Neburyx loaded one page of 25 accounts and said what remains: `26 shown · ≥ 15 not yet retrieved (lower bound …)`. The grouped item reads `Account 25 / 40`. To get the next page, right-click the device again and choose **Expand with filters…**. The panel offers **Load 25 more** for **Account**. You decide how far to go, and every page is bounded.

## The Heavy operation warning

Sometimes an expansion would be very large. Before it loads, Neburyx may show a bar named **Heavy operation**, with a line such as:

```text
Estimated 1,000 matches · warning threshold 500
Refine filters or continue with a bounded limit of 25.
```

It means: this expansion is estimated to be bigger than your source's warning threshold (a lower bound that reaches the threshold counts too). The threshold is a setting of the source (500 by default), which your operator can change. The bar never refuses, and what you continue with is still bounded by the usual read limits. It gives you three choices:

- **Refine filters**: narrow the expansion first, for example to one neighbor type or a shorter time window.
- **Continue with 25** (an example: the number is the bound that applies, which can be lower if you chose a smaller page size or the source's limit is lower): load one first page of at most that many. When the expansion covers several neighbor types, the bar says the limit is per type, so the page can be 25 of each type.
- **Dismiss**: load nothing.

The estimate counts all time, even when your time window would load less, and it is labelled with how sure it is (`~` estimated, `≥` lower bound). The demo data has no item large enough to trigger the bar, so this guide has no picture of it. A source with large items shows it.

## Why this matters for an investigation

A number you can trust is worth more than a picture that looks complete. When you see `≥ 15 not yet retrieved`, you know the picture is partial and that at least that much is left out. When you see `exact`, the number is exact within what the label says it counts. Write down which of the two you are looking at when you report.

## Where to go next

[Evidence, and what "not verified" means](evidence.md).
