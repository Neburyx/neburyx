# Common questions and limits

## What Neburyx does not do

Knowing the limits helps you trust the rest.

- **It does not write to your graph database.** It only reads, with the login the operator gave it. The header of an investigation says **read-only**, always.
- **It does not run a query you type.** There is no query box. Reads come from built-in templates and from approved, read-only, parameterised queries that the operator keeps in the mapping folder. No model writes a query either.
- **It does not combine sources.** One investigation reads one source. If you have two sources, you have two investigations.
- **It does not guess a number.** Every count says whether it is exact, estimated, a lower bound or unknown. If you see `≥`, the number is a floor, not the total.
- **It does not give a verdict.** A summary or an answer says what the items show and cites them. It refuses to say that someone is guilty, or what they intended. A lead from **Look for me** is a place to look, not a conclusion.
- **A saved view or an export is not evidence.** Only an [evidence pack](evidence.md#evidence-packs) is signed.
- **It does not load everything.** Expansion is bounded, paged and, by default, limited to the last 7 days for relationships that have an observed time. [Expand safely](expand-safely.md) explains why.

## Something looks wrong

| What you see | What to try |
|---|---|
| The first-run page says there is no source connected | Ask your operator, or follow [Connect your Neo4j](../install.md#connect-your-neo4j). |
| A search finds nothing | Search a value of a property the mapping indexes, such as an account ID. Only those are searched, and only where the source has an index. While sensitive values are masked, masked properties such as names are not searched, and text that only starts like a value is not searched. Search an identifier instead. See [Find and open a starting point](find-a-starting-point.md). |
| An expansion loads fewer items than the count says | The 7-day window may apply, or a time window or type filter you set in **Filters**, or there is a next page. Use **Expand with filters…** and set the window to **All time**, or load the next page. See [Expand safely](expand-safely.md#the-7-day-window). |
| A count has `≥` in front of it, or says `lower bound` | It is at least that number, and may be more. Expand further, or page on, to read more. |
| **Heavy operation** appears | A step would read a lot. Choose **Continue with 25** (the number can be lower) for a bounded first page (per neighbor type when it covers several), or **Refine filters** to narrow it first. |
| **Not verified** beside **read-only** | Normal on Neo4j Community. It is about the login, not about what Neburyx does. See [Evidence](evidence.md#what-read-only-verified-and-not-verified-mean). |
| **Look for me** ends `partial` | Read the **Checked list**, then run it again. See [Find connections](find-connections.md#look-for-me). |
| **Ask**, **Summarize** or the **Assistant** are dimmed or say they are not available | The AI provider key may not be set, the feature may be switched off, Summarize may lack its token key, or the app could not read the status. Ask your operator. See [Ask and the assistant](ask-and-the-assistant.md). Everything else still works. |
| **Evidence pack** is locked in the export dialog | Packs need two operator settings. See [Save, reopen and export](save-reopen-export.md#evidence-packs). |
| A reopened investigation looks different from when you saved it | A saved view stores the view, not the data. Reopening reads the graph again, so your graph database may have changed. |
| Buttons such as **Views**, **Export** or **Save** are out of sight | The pictures of this guide are taken in a window 1440 pixels wide. In a narrower window some controls of the header can be pushed out of view. Make the window wider. |
| The numbers or dates in your picture differ from this guide | The demo data has times relative to the day the demo is loaded, so after a few days the default 7-day expansion loads fewer relationships (choose **All time**, or load the demo data again). A new graph is laid out fresh, and counts such as `≥ 2 not yet retrieved` can change a little as Neburyx reads totals. A saved investigation keeps its positions. |

## A few questions

**Can I break my data by clicking around?** No. Nothing in the app changes your graph database. **Hide**, **Collapse** and **Delete** act on your view and your investigations, not on your graph.

**Why did my investigation appear in the list when I did not save it?** Every investigation you open is listed and autosaved as a draft, and marked **Unsaved** in its header until you save it (and again after a later change). See [Save, reopen and export](save-reopen-export.md#your-draft-saves-itself). See [Save, reopen and export](save-reopen-export.md).

**Can I type a person's name into the notes?** Please do not. The save dialog warns: "Don't type customer names; others may see this text." Use identifiers and referral references.

**What is the "Look up outside…" item?** Where the operator has named a destination, it shows exactly what would be sent and where, and sends nothing until you confirm. Without a destination it says **Not set up**. A Viewer cannot use it. See [External lookup](../external-lookup.md).

**Where is the full reference?** [Using Neburyx](../using-neburyx.md) is the reference for every page and control, and [the documentation index](../README.md) lists the rest, including install, configuration and the mapping guide.

## Where to go next

Back to [the guide's start](index.md).
