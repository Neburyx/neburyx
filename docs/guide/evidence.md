# Evidence, and what "not verified" means

Every line on the canvas has a reason to be there. This page shows you how to see that reason, how a stored link differs from a derived one, and what the read-only label does and does not prove. Everything here uses the synthetic demo data.

## See why a relationship is there

Right-click a line (not an item). The menu offers:

- **Why is this relationship here?** (`↵`)
- **View supporting records**
- **Find paths between endpoints**
- **Open source record** (only where your mapping gives a link for that kind of relationship)

Choose **Why is this relationship here?**. The **Relationship evidence** panel opens. For a line between Account `AC-0000050` and Device `DV-000010` it says:

- **Stored relationship**: the source holds this relationship itself.
- A plain sentence: "The source records this USES_DEVICE relationship from Account AC-0000050 to DV-000010."
- **Supporting source records**: the identifier of the record behind it, here `SRC-UD-0000060`, with a link to the made-up demo page for that record. That page does not exist: the demo's link points at a name that opens nothing.
- A line under the title, `Selected relationship · source read-only: not verified` (when you open the panel from search with **View evidence**, it reads `Source read-only: not verified`). [See below](#what-read-only-verified-and-not-verified-mean).

The panel has three tabs, **Evidence**, **Properties** and **Source**.

![The Relationship evidence panel for the USES_DEVICE relationship from Account AC-0000050 to DV-000010. It says Stored relationship, gives a one-sentence reason and lists the supporting source record SRC-UD-0000060.](../images/guide/relationship-evidence.png)

In the demo data only the device and network-address relationships carry source record identifiers. Neburyx shows the records your source holds and does not make one up. A relationship that has no stable ID in the source, or an aggregate line that stands for many relationships, can show an aggregate panel with counts and sample values instead. When the source holds no record for a relationship, the panel says so, and when a supporting relationship has no stable ID in the source, the panel of a derived relationship says `No stable ID in the source: its records are not listed`.

## Stored lines and derived lines

| Line | What it means |
|---|---|
| Solid | A relationship stored in your graph. |
| Dashed, labelled `derived` | A rule in the mapping decided the two items are linked. Nothing is stored for it in your graph. |

Take the accounts that share a device. In the demo data `AC-0000050` and `AC-0000051` both use `DV-000010`. To draw the derived lines, select `AC-0000050` and choose **Show** beside `Linked Account · 7 · rule-derived` in the inspector. A dashed line labelled `shared-device · derived` then joins them. (The mapping can exclude devices it marks as shared on purpose, so that they do not link accounts.) Choose **Why is this relationship here?** on it and the panel says:

- **Derived relationship**
- "Derived by rule shared-device (version 1). Account AC-0000050 and Account AC-0000051 are linked through the shared Device shown below."
- **Supporting relationships**: the device, `DV-000010`, and the stored relationships that make the link (these two, when the source supports them), `USES_DEVICE: Account AC-0000050 → DV-000010` with record `SRC-UD-0000060`, and `USES_DEVICE: Account AC-0000051 → DV-000010` with record `SRC-UD-0000061`.
- **No confidence score**. A derived link is a rule that held, not a probability.

So a derived line shows you the rule and its version, and the stored relationships it rests on where the source and the read can supply them. If you disagree with a rule, the answer is in the mapping, which the operator keeps ([mapping guide](../mapping-guide.md)).

![Account AC-0000050 expanded in the middle of the canvas, with solid sourced lines to its transactions, devices and addresses and dashed lines labelled shared-device derived to other accounts. The inspector on the right lists the account's relationship ends, including two Linked Account rows marked rule-derived, and the legend at the bottom left says sourced and rule-derived.](../images/guide/derived-links.png)

## The Evidence tab of an item

Select an item and open **Evidence** in the inspector. It lists the stored, derived and aggregate relationships of that item that are on the canvas, one line each. For Account `AC-0000050` you see its `USES_DEVICE` relationships to `DV-000010` and `DV-000003`, then a `shared-device` line for each account that shares a device with it. Choose a line to open its **Relationship evidence** panel.

This is the quickest way to answer "what am I looking at for this account, and why?".

## Look up a record by its identifier

If you start from a record identifier, such as `SRC-UD-0000060`, search finds it as an **Evidence record** and offers **View evidence**. See [Find and open a starting point](find-a-starting-point.md).

## What "read-only verified" and "not verified" mean

Neburyx only ever reads your graph. That is a rule of the product, and it holds whatever you see on screen. The **header of an investigation says read-only** all the time.

A second question is different: *can the login Neburyx uses to read your graph database also write?* If the operator gave it a login with write rights, the product still would not write, but you may want to know that the login could. Neburyx checks it and tells you. The result appears in the evidence panel, with the wording in the table, and on the **Sources** page, which shows the same result under **Read-only verified** in shorter words:

| Label | What happened |
|---|---|
| **Source is read-only · privileges inspected** | Neburyx listed the login's privileges and found no write right. |
| **Source is read-only · write probe, rolled back** | The operator ran the opt-in write probe: one attempted write, always rolled back, confirmed the login cannot write. |
| **Source login can write** | A check showed the login can write. Neburyx still does not write. Ask the operator for a read-only login. |
| **Source read-only: not verified** | No check could prove that the login cannot write. |

**Not verified is normal** on Neo4j Community, which cannot list privileges, and it is what you see on the demo data. It does not mean something is wrong, and it does not mean Neburyx wrote anything. It means that Neburyx cannot prove, from the database side, that the login could not.

The demo's logins are ordinary logins that can write, so do not use them for real data. Getting a proof takes two separate steps for the operator: give Neburyx a login that can only read ([A login that can only read](../install.md#a-login-that-can-only-read)), then run a check that can show it. The write probe is an opt-in diagnostic for a test environment, never for a source you cannot afford to touch.

## Evidence packs

An **evidence pack** is a signed zip of the evidence behind a view. It is the only export that is signed. It needs settings that the operator makes, a signing key and a place to keep packs, and the shipped Compose file needs an extra writable mount for the packs. A pack is made by several reads in a row, so it can be partial. When sign-in is on, only an Administrator or Investigator who owns the investigation can make one (a Viewer cannot), and its signature shows that the files are as the application signed them. It does not make the data inside true or legal evidence. Without the settings, the **Export** dialog shows the **Evidence pack** choice as unavailable and says so. That is the case on the demo stack in this guide. [Save, reopen and export](save-reopen-export.md) shows the dialog, and [Evidence packs](../evidence-packs.md) describes how an operator turns them on and how a pack is checked offline.

## Where to go next

[Find connections](find-connections.md): groups that share a device, paths and patterns.
