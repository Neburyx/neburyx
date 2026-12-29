# Save, reopen and export

Neburyx keeps a draft of your work for you. This page explains what it keeps without being asked, how to keep a named copy, how to come back to it, and how to take a view out of the app.

**If your role is Viewer** (only where [sign-in](../identity.md) is on): what you open is kept in the browser and never saved, and Save, Views, Export and evidence packs are not yours to use.

## Your draft saves itself

Every new investigation you open appears at once on the **Investigations** page. Its header, and the **Recent** list on Home, mark it **Unsaved**. Neburyx keeps a draft of it as you work (this is called autosave), a few seconds after each change, so you can come back to the investigation from the list.

**Unsaved** means that the current draft is not the state of a named copy: either you have never saved it, or you have changed it since. Earlier named copies still exist. It does not mean "will be lost". Autosave can fall behind or fail, for example when the connection drops. The app then says `Changes not saved. Trying again.` Before you leave, look in **Views** for the time of your last autosave (`Your draft autosaved at … UTC`), or choose **Save** and wait for it to finish.

## Save a named copy

Choose **Save** at the top right. The **Save investigation** dialog opens.

![The Save investigation dialog over a canvas. It says View settings only, no source data is copied. It has a Name field already filled with Account AC-0000050, an optional Note, a list headed What is saved (Source, Visible and hidden items, Filters, Positions, Notes), and a line saying a saved view stores the view, not the data, and that reopening reads the graph again. Buttons are Cancel and Save investigation.](../images/guide/save-dialog.png)

- **Name**: filled in for you with the title of the investigation. If you change it, the investigation gets the new title too.
- **Note (optional)**: context for your next review.
- Both fields warn you: **Don't type customer names; others may see this text.** Use an identifier or a referral reference instead.

The dialog lists **What is saved**: the **Source**, the **visible and hidden items**, your **Filters**, the **Positions** of the items, and **Notes**. And it says the most important thing: **a saved view stores the view, not the data. Reopening reads the graph again.** So if your graph database changed, the reopened picture can differ from the one you saved.

Choose **Save investigation**. The label near the title changes from **Unsaved** to **Saved**, with the time in UTC:

![The top of the canvas after saving. Next to the title Account AC-0000050 a label says Saved 04:11 UTC, followed by the source status banking-demo, read-only, connected.](../images/guide/saved-header.png)

## The investigation menu

The `···` beside the title opens the menu of the investigation: **Rename**, **Close**, **Archive** and **Delete**. Archived investigations are hidden from the list by default. A deleted investigation stays restorable for 30 days by default (your operator can set another number, see [retention](../configuration.md#retention)).

## Views: go back to an earlier state

The **Views** menu at the top right lists your named views. It says: "Your draft autosaved at … UTC. Named views never change. Restoring copies a view into your draft." So you can try something risky, and go back, without ever changing the named copy. Be careful when you restore: it replaces everything in your draft (layout, filters, hidden items, groups and notes), and your current draft is not kept. Save the current state first if you want to keep it.

## Find your work again

Open **Investigations** in the left sidebar.

![The Investigations page. Tabs read Investigations, Saved views and Evidence packs, not available. Filters are Status, Source and Title or referral, and a Deleted button. A table lists each investigation with its starting entity, source, the time it was last edited in UTC, and its entity and relationship counts.](../images/guide/investigations-page.png)

- The **Investigations** tab lists them, with the starting item, the source, the **Last edited (UTC)** time and the count of entities and relationships.
- The **Saved views** tab lists your named copies.
- Filter by **Status**, **Source**, or text in the **Title or referral**. Choose **Deleted** to see deleted ones; they stay restorable for 30 days by default.
- Choose a title to open it. The `···` at the end of a row offers the actions that fit its status, such as **Open**, **Rename**, **Close**, **Reopen**, **Archive** and **Delete**.
- **Evidence packs · not available** is a tab with a lock. It is explained [below](#evidence-packs).

Where [sign-in](../identity.md) is on, an Administrator also has **Oversight (Administrator)**, which lists everyone's investigations on the sources granted to them. Opening another person's is read-only, does not show the owner's notes, and is recorded in the audit log.

## Export

Choose **Export** at the top right. The **Export current view** dialog opens.

![The Export current view dialog. Format choices are JSON, CSV, PNG and a locked Evidence pack, with the note that no signing key and no place to keep packs are set up, so packs cannot be made. A box headed Every export starts with shows the source, the exported time, the scope, the coverage and the masking. Below are a locked Include AI case summary option, a Mask critical fields button that is off, and the line Exports are partial views, not signed evidence.](../images/guide/export-dialog.png)

| Format | What you get |
|---|---|
| **JSON** | A data file of the view. |
| **CSV** | A zip file holding two spreadsheet-style files, `entities.csv` and `relationships.csv`. |
| **PNG** | A picture. |
| **Evidence pack** | A signed zip. Needs operator settings; see below. |

A JSON or CSV file begins with a short header, shown in the dialog before you download: the **source**, the **exported time** (UTC), the **scope** (`current view (partial)`), the **coverage** (for example `14 shown · ≥ 5 not yet retrieved`) and whether **masking** is on. Anyone who opens the file can see from the header that it is a part of the picture, not all of it.

Two more choices:

- **Mask critical fields**: off in the picture (`exports include all values`). Turn it on to hide the fields the mapping marks as personal. For the account in the picture that is `holderName` and `phone`; other kinds of entity have their own. It is locked on when the view is already masked, or when your policy requires masking. If you turned [Mask sensitive values](read-the-canvas.md#hide-sensitive-values) off, it starts off and the file holds the values, under a header that reads `masking: off`. Every download of such a file is recorded, and it is given only while you may still see the values.
- **Include AI case summary**: locked unless the summary is set up. Even then you must first draft a summary of this investigation with **Summarize**, and it must be unedited and not expired. For PNG it stays visible but is disabled. See [Ask and the assistant](ask-and-the-assistant.md).

The dialog ends with the point to remember: **Exports are partial views, not signed evidence.** A saved view and an export are working papers. If a review needs a record that others can check, make an evidence pack.

## Evidence packs

An evidence pack is a signed zip of what the view shows, read again through your access, with the queries that read it. It is the only signed export. It needs settings that the operator makes (a signing key and a place to keep packs, with an extra writable mount in the shipped Compose file). A pack is made by several reads in a row, so it can be partial. For a person some types are hidden from, a pack holds no picture of the view; it says the image is absent and still passes the offline check. When sign-in is on, only an Administrator or Investigator who owns the investigation can make one (a Viewer cannot). Its signature shows that the files are as the application signed them. It does not make the data inside true, or legal evidence. On the demo stack of this guide neither is set up, so the **Evidence pack** choice is locked and the dialog says so. That is expected. When they are set up, packs are listed on the **Investigations** page under **Evidence packs**. How an operator switches them on, and how a pack is checked offline, is in [Evidence packs](../evidence-packs.md).

## Where to go next

[Ask and the assistant (optional)](ask-and-the-assistant.md).
