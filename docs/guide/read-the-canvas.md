# Read the canvas

The canvas is where you spend most of your time. This page explains what is on it, so that every line, badge and number means something to you.

Here is Account `AC-0000050` after one expansion, with the account selected:

![The canvas after expanding Account AC-0000050. The account sits in the middle with its neighbors around it: transactions, two devices and an IP address, joined by labelled lines such as INITIATED and USES_DEVICE. Two grouped items read Transaction 10 / 11 and IP address 1 / 2. The inspector on the right shows the account's properties and counts. The header above shows the investigation name, Unsaved, the source and the Ask, Assistant, Summarize, Look for me, Views, Export and Save controls.](../images/guide/graph-expanded.png)

## The two count lines

The box at the top left says, in two lines, how much you are looking at and how much is not here yet:

```text
14 entities · 13 relationships · loaded · exact
14 shown · ≥ 2 not yet retrieved (lower bound · 13 entities not yet counted)
```

- The first line counts what is **loaded** on the canvas.
- The second line counts what is **shown** and how much is **not yet retrieved**: relationships of the items on the canvas that exist in the source but are not loaded, because you have not asked for them. Neburyx works it out from the counts it has already read, so this line can change a little while the counts arrive, even if you do nothing.

Each number carries a word that says how sure it is:

| Word | Meaning |
|---|---|
| **exact** | This is the number, within what the label says it counts. `14 entities · 13 relationships · loaded · exact` is exactly the items loaded now. The count may come from the source or from what Neburyx holds. |
| **estimated** | An approximate number, worked out from something cheaper than counting. It is shown with `~`. It may count some things twice, for example a neighbor shared by two items. |
| **lower bound** | At least this many, and possibly exactly this many. It is shown with `≥`. Neburyx stopped counting at a limit, or could not count some part. |
| **unknown** | Neburyx has no number to give. It does not invent one. |

A line such as `≥ 2 not yet retrieved (lower bound · 13 entities not yet counted)` means: at least two relationships are waiting, and there may be more, because for 13 of the loaded items Neburyx has not yet read a total. It counts relationships, not new items, so it does not tell you how many new items will appear. Treat a lower bound as a floor, never as the total, and never as a measure of how complete your network is.

## Items and lines

- Each **item** has an icon for its type (an account, a device, an address, a payment) and a label with its title and its type, and its state when it has one, such as `Account · active`.
- Each **line** is a relationship, named on the line (`USES_DEVICE`, `INITIATED`). An arrow shows the direction stored in the source.
- A **solid line** is a relationship stored in your graph. When many source relationships join the same two items, one thick solid line can stand for them all, with a count (the legend calls it **aggregate**). A **dashed line** between two items is derived: a rule in the mapping decided that they are linked, for example because two accounts use the same device. The legend at the bottom left says `sourced` and `rule-derived`. [Evidence](evidence.md) shows how to see the reason for either.
- A **grouped item** such as `Transaction 10 / 11` stands for the neighbors of one type that are not all loaded. It is not an item of your graph, and the thin dashed line that joins it is not a derived relationship. It counts relationship ends: **10 of 11 loaded**. In the demo data each relationship leads to a different transaction, so that means ten transactions are on the canvas and one more exists. Grouped items let you see that more exists without drawing all of it.

### The legend

Press `L`, or choose the legend at the bottom left, to open the legend. It explains the icons and lines, and it lists the **style rules** of your mapping.

![The legend panel open over the canvas. It lists the entity types with their icons, then the line styles: sourced, stored in your graph; rule-derived, not a source relationship; aggregate, many source relationships as one with a count; and an arrow showing stored direction. Under Style rules from neburyx.yaml it lists an amber badge for a frozen account, a larger node for a large transaction (amount above 4,000), and red colour for a reversed transaction.](../images/guide/legend.png)

Style rules are how your operator makes important states stand out. In the demo data, a **frozen account** has an amber badge, a **transaction above 4,000** is drawn larger, and a **reversed transaction** is red. Your own mapping may have different rules. A rule only changes how an item looks. It never changes what is loaded.

## Select something to learn about it

Click an item to select it. The **inspector** opens on the right. It has four tabs:

- **Overview**: the main properties, and a count of the item's relationships by type. In the picture above the account has `15 · exact` relationship ends in the source: 2 devices, 2 addresses and 11 transactions, each labelled **exact**. It also says how many of them are loaded (`13 of 15 sourced relationship ends loaded · 2 not loaded`). Lines such as `Linked Account · 7 · rule-derived` count accounts reached through a rule, with a **Show** link that loads them.
- **Relationships**: the item's relationships grouped by type, with the other end of each, how many are loaded of how many exist, and a way to select them.
- **Properties**: the mapped properties that were read for the item, with **Copy ID** and **Copy all**, and the switch that hides sensitive values. It says so when a value is unavailable or was cut short.
- **Evidence**: the stored, derived and aggregate relationships of the item that are drawn, and the evidence behind them. [Evidence](evidence.md) covers it.

The buttons at the top of the inspector are **Expand**, **Pin** and **Hide**. **Pin** keeps an item where it is. **Hide** takes an item out of view without deleting anything.

To select several items, hold `⌘` (`Ctrl` on Windows and Linux) or Shift while you click, drag with the Box select tool, or press `⌘A` (`Ctrl+A`). A bar appears with what you can do to the selection: **Expand**, **Find paths between**, **Compare**, **Group**, **Pin**, **Hide**, **Show only these** and **Copy IDs**. **Compare** puts two to five entities, or two to five relationships, side by side (not a mix of both).

## The tools on the left

The strip of seven icons on the left opens a panel for each tool. Choose the icon again to close it.

1. **Explore**: the Select (`V`), Pan (`H`) and Box select (`B`) tools, plus Select all, Invert selection and Clear selection.
2. **Filters**: narrow what is drawn. See below.
3. **Paths**: a bounded search for paths between two items. See [Find connections](find-connections.md#find-a-path-between-two-items).
4. **Patterns**: built-in ways of looking. See [Find connections](find-connections.md#patterns).
5. **Search**: find an item that is already on the canvas (**On canvas**), or add one from the source (**Add from source**).
6. **Group loaded nodes**: tidy what is loaded into groups.
7. **Table columns**: choose the columns of the table below.

### Filters

**Filters** hides items on the canvas without fetching or removing anything. (Its entity and relationship type choices also narrow the next expansions you ask for.) You can filter by **entity type**, by **relationship type**, by a **time window** (in UTC) and, where your mapping allows it, by property values such as an account's status or a transaction's channel.

![The Filters panel open beside a small graph of one device and the accounts that use it. The panel lists entity types as toggle chips, a Relationship types menu, a Time window menu set to Any time, and property filters for account status, account kind and device platform. A line at the bottom says 7 of 7 match, exact, 0 hidden, and that property filters apply to loaded items only.](../images/guide/filters-panel.png)

A property filter only looks at what is already loaded. It never asks the source for more. The panel says how many loaded items match, for example `7 of 7 match · exact · 0 hidden`. That count leaves out items you hid by hand and, in a focused neighborhood, items outside the focus.

The **time window** has a second job when you expand an item: if you set one and the item has no window of its own from an earlier choice, the next expansions use it. See [Expand safely](expand-safely.md#the-7-day-window).

### Group

**Group loaded nodes** rearranges what is loaded by **Entity type**, by a **Property**, or by connected **Component**, and it can collapse each group into one item. Nothing new is fetched. The counts in the panel are loaded items, not totals in the source. Groups are saved with the investigation.

### Table

The **Table** button at the bottom left opens a table of what the canvas shows, in two tabs, **Entities** and **Relationships**. It stays in step with the canvas. Choose **Inspect** on a row to open that item in the inspector, and use **Group by**, the filters in the column headings and **Search rows** to find your way around. The **Table columns** tool chooses the columns and can copy or export the table as CSV.

![The table panel open under the canvas, listing the seven loaded entities of the device DV-000010: the device and six accounts, with their type, a key property summary and the latest observed time of their loaded relationships, in UTC. A group-by menu and a search box are above the table. Each row has an Inspect link.](../images/guide/table-panel.png)

## Move around

- Zoom with the **−** and **+** buttons at the bottom right. **Fit to view** (`⌘0`) fits everything on screen.
- The layout menu at the bottom right, which says **Force**, offers **Force** (related items pulled together), **Hierarchical** (a flow reads down the page), **Radial** (rings around one item), **Grid**. The menu also has a separate **Physics** switch that keeps the Force layout moving. Physics starts off, and works only with Force and up to 450 shown entities. A layout only moves items. It never loads or removes any. See [Layouts](../layouts.md).
- Right-click an item or a line for the menu of actions. [Expand safely](expand-safely.md) goes through it.

## Hide sensitive values

Your mapping can mark some properties as sensitive, such as a name. On the **Properties** tab, the switch **Mask sensitive values** hides those values on the canvas, in the table and in what the AI features see. The tab shows how many sensitive fields are currently shown, for example `2 sensitive fields are shown`. Masking also protects those properties in what the AI features read. It cannot protect what you type yourself, so do not type sensitive personal details into a question or a message. Turning masking on or off clears an open Ask answer or summary draft, so ask again afterwards.

Where [sign-in](../identity.md) is on, these values are masked for everyone when the app is opened, and the switch is on. It stays locked, with **Locked by policy** under its name, unless your grant on the source lets you see them: you are an Administrator with a grant for it, or an Investigator with the [sensitive-properties grant](../grants.md#the-sensitive-properties-grant) on it. Then the note under the properties says that your grant allows it, and you can turn the switch off. It reads **Off · your grant allows it**, and the values are shown on the canvas, in the table, in exports and in what the AI features show. **Summarize** and the assistant then also send them to the model provider. Every reveal is recorded in the audit log, and when it cannot be recorded nothing is shown. Turning the switch off applies to this source only, and it is on again after you reload the page.

## Where to go next

[Expand safely](expand-safely.md).
