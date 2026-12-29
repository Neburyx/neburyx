# Find connections

Once you have an item on the canvas, you often want to answer a question such as "who else uses this device?", "is there a link between these two accounts?" or "does money go round in a circle?". Neburyx has four ways to ask. All of them are bounded, all of them only read, and each shows what it checked.

The examples use the synthetic demo data. Device `DV-000010` is used by six accounts, and Account `AC-0000040` sits in a loop of three accounts. The loop is described in [Try with demo data](../try-with-demo-data.md).

## Groups that share something

Open Device `DV-000010` from search. It starts alone. Expand it (press `e`) and its accounts appear: `AC-0000050`, `AC-0000051`, `AC-0000052`, `AC-0000053`, `AC-0000054` and `AC-0000055`, each joined to the device by a `USES_DEVICE` line.

![Device DV-000010 in the middle of the canvas with six accounts around it, each joined by a USES_DEVICE line. The count lines at the top left say 7 entities and 6 relationships, loaded and exact.](../images/guide/shared-device-group.png)

That picture is already an answer: six accounts share one device. Neburyx can also draw the group as dashed `shared-device · derived` lines between the accounts. Expanding does not draw those. Select an account, such as `AC-0000050`, and choose **Show** beside `Linked Account · 7 · rule-derived` in the inspector. [Evidence](evidence.md#stored-lines-and-derived-lines) shows the reason behind such a line.

## Find a path between two items

Open the **Paths** tool in the left rail (third icon). The **Bounded path search** panel asks for:

- **From** and **To**: type to search, then choose an item. The item does not have to be on the canvas.
- **Max hops**: how many relationships the path may cross (a hop is one relationship). 1 to 4 here, the default being 3. Your source's settings can allow fewer.
- **Direction**: **Either**, **Out** (follow relationships in the direction stored, from the start) or **In** (against it).
- **Result cap**: 5, 10, 15 or 25, within what the source allows.
- **Allowed relationships**: which kinds of relationship the path may use.

Choose **Find paths**. The search has a 5 second timeout here, and the panel says so beside the button.

For `AC-0000050` to `AC-0000052` it finds two paths of two hops each:

![The Bounded path search panel with Account AC-0000050 as the start, Account AC-0000052 as the end, three hops, either direction and a cap of five. The result says 2 paths, cap not reached. Path 1 goes through the address ip-00010 and path 2 goes through the device DV-000010. Each step shows the evidence record that backs it.](../images/guide/find-paths.png)

The result line, `2 paths · 0.02 s · cap not reached`, tells you how many it found, how long it took and whether it stopped because it reached your cap. If it says the cap was reached, there may be more paths: raise the cap or narrow **Allowed relationships**. Each step lists the source record that backs it (where the source has one). Choose a result and **Add to graph** to draw the path. Once its relationships are on the canvas, you can open their evidence as [Evidence](evidence.md) describes. Not every path has record IDs on every step.

You can also start from an item: right-click it and choose **Find paths from here…** (`⇧P`) or **Find paths to…**. With two items selected, **Find paths between** in the selection bar does the same. Each opens the panel with the ends filled in and sends nothing until you choose **Find paths**.

## Patterns

A pattern is an approved way of looking, with no query language to learn. Open the **Patterns** tool in the left rail (fourth icon).

![The Patterns panel open beside Account AC-0000040. It lists three general patterns, Shared devices, Shared addresses and Connected accounts, and four AML patterns, Fan-out, Fan-in, Cycles and Rapid pass-through. Only the four AML patterns have a Run button. My patterns shows 0.](../images/guide/patterns-panel.png)

- **Built-in general**: Shared devices, Shared addresses and Connected accounts.
- **Built-in AML typologies**: AML is anti-money laundering, and a typology is a ready-made pattern of money movement. The banking pack ships four: Fan-out ("one account sends to many accounts", here at least ten different accounts), Fan-in ("many accounts send to one account", at least ten), Cycles ("money leaves an account and comes back to it", three steps out and back) and Rapid pass-through ("money arrives and leaves again within 24 hours", two transfers). The numbers are the pack's own starting points, and your operator can change them. In the panel the four AML patterns have a **Run** button; choosing a general pattern, such as Shared devices, opens its form, which has **Run pattern**. [AML typologies](../aml-typologies.md) explains them.
- **My patterns**: patterns you saved yourself. It is empty at first. (The Patterns page also has **Shared with me**.)

To try one, open Account `AC-0000040` and choose **Run** on **Cycles**. The result says `1 match · Exact` and shows the loop, `AC-0000040` to `AC-0000041` to `AC-0000042` and back to `AC-0000040`, each step a `TRANSFERRED_TO` relationship.

![The Cycles result for Account AC-0000040. It says 1 match, exact, counted by the source. Match 1 lists Account AC-0000040, AC-0000041, AC-0000042 and AC-0000040 again, joined by TRANSFERRED_TO. Buttons offer Add all 1 to graph, Copy to builder and Add to graph.](../images/guide/pattern-cycles-result.png)

Nothing is drawn until you choose it. **Add all 1 to graph** or **Add to graph** puts the match on the canvas. **Copy to builder** opens a copy of the pattern to change. The built-in pattern itself never changes.

The **Patterns** page lists them all under **My patterns**, **Shared with me** and **Built-in**. It is at `/patterns` on the same address as the app.

![The Patterns page with three tabs, My patterns 0, Shared with me 0 and Built-in 7. The My patterns tab is selected and shows an empty-state message instead of patterns.](../images/guide/patterns-page.png)

The seven built-in patterns belong to the banking pack; another pack has its own. A pattern is a way to find something worth a look. It is not a finding that someone did something wrong.

## Look for me

Where [sign-in](../identity.md) is on, a Viewer can run patterns but cannot save or change one, and cannot use Look for me.

**Look for me** is the button at the top right of an investigation. It runs a fixed plan of checks, starting from your selection (or from what the canvas shows, if nothing is selected), and ranks what stands out. It does **not** use a model and does not need an AI key. (An operator can switch it off, and then the button is not there.) Every read is bounded and read-only, on this investigation's source only.

Open it on Device `DV-000010` and it shows the plan before it does anything:

![The Look for me panel for Device DV-000010. It says it runs a fixed set of checks, with no model, lists seven phases from Read the selection to Find shared identifiers, states the limits up to 40 reads and up to 1:00, and has a Start button. Nothing is added to the canvas unless you choose it.](../images/guide/look-for-me-plan.png)

To get the pictured run, expand `DV-000010` and clear the selection first. The panel says what it starts from: here `The 13 elements loaded on the canvas · exact`, which are the 7 entities and 6 relationships of the picture. The seven phases are **Read the selection**, **Widen to related elements**, **Run the mapped patterns**, **Find cycles**, **Rank and group**, **Summarize flows** and **Find shared identifiers**. The limits, `Up to 40 reads · up to 1:00`, are set by the server. Choose **Start**.

When it ends, the panel says how it went:

![The Look for me result for Device DV-000010. It says Finished, 6 of 7 phases ran, partial, and at least 10 leads, ranked, lower bound. Buttons offer Show leads, Checked list and Run again. Tabs list Leads, Checked list and Phases. The first lead says these elements share a connection, at least 7 elements, with 7 cited elements, exact.](../images/guide/look-for-me-leads.png)

- **Finished … 6 of 7 phases ran · partial** means the run reached its leads, but some phases did not run or did not finish. The panel names which. **Partial is not a failure**, and it is not hidden: read the **Checked list** to see what was and was not looked at, and choose **Run again** if you want another go.
- `≥ 10 leads, ranked · lower bound` is a count with its label. There may be more than ten.
- Each lead says what it found and how many elements it cites, with a count label. A lead marked **On canvas** is already drawn.

The panel ends with a promise: "Adding a lead puts its cited elements on the canvas. Nothing changes until you click it." A lead is a place to look, not a conclusion.

## Where to go next

[Save, reopen and export](save-reopen-export.md).
