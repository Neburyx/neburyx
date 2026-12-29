# Ask and the assistant (optional)

Neburyx has three features that use an AI model: **Ask**, **Summarize** and the **Assistant**. They are optional. Everything else in this guide, including **Look for me**, works without any of them and without a key. Where [sign-in](../identity.md) is on, a Viewer cannot use any of these, or Look for me.

This page tells you what each one does, what the operator has to set up, and what you see when it is not set up. It does not show a live answer, because the demo in this guide runs without an AI key. For the setup itself, see [Switch the AI features on](../ai-preview.md).

## What they have in common

- **Read-only.** They read through the same gate as everything else, and nothing they do changes your graph.
- **No query writing.** A model never writes a database query. Ask picks one of a list of approved question types and fills in its values; those values reach the database only as parameters.
- **Cited.** An answer is checked by the server before it is shown, and each sentence ends with numbered markers that stand for what it rests on. Pressing a marker selects that item on the canvas when it is drawn. When it is not drawn, the panel says why (for example that it is outside the current view). A marker can also stand for a read the server made, or for a description from the mapping.
- **Not a verdict.** They describe what the items show. They do not say that someone is guilty, or what someone intended.
- **What you type is sent as you typed it.** Masking protects the supported properties in the data they read, but your own question or message goes to the model as written. Use identifiers and referral references, and leave sensitive personal details out.

## Ask

**Ask** (top right of an investigation) answers one question at a time, for example "Which accounts use the same device as AC-0000050?", a kind of question the banking pack ships. You type it, press **Send** (or Enter), and Ask:

1. chooses which approved question type it matches, and tells you: **Understood as …**, with the values it took from your question;
2. runs it, bounded, through the gate;
3. shows the result: a count with the quality of that count (**Exact**, **Estimated**, **Lower bound** or **Unknown**), or several counts, an entity or rows, then an **Answer** with citations;
4. offers **Add to graph** to draw what the result lists, with a button such as **Add first 25 to graph** when the result counts more than it lists. Some results have nothing to draw, and then it says so.

If Ask cannot answer, it says so in a card titled **Ask did not answer**, gives the reason, and offers the manual tools: **Open Paths**, **Open Filters**, **Search by stable ID** and **Expand**. If a question would read more than the source allows without asking, Ask stops first, shows a lower bound such as `≥ 500 matches`, and offers **Continue**, which reads a first page only.

### What Ask needs

- A **provider key**, set by the operator.
- A **folder of question types** for your source. In it, a folder named for the source holds two files: `classification.md` and `intents.json`. The demo packs ship these files. Without them nothing can be asked of that source.

## Summarize

**Summarize** drafts a few short, neutral sentences about the items on the canvas, each citing the items it rests on. A sentence without a valid citation is removed. The draft is not a finding. It is not added to your investigation notes until you choose **Copy to notes**, which stores the eligible sentences of an unedited draft as AI notes of the view (edited text cannot be stored). Neburyx keeps a record of each summary run, for a time the operator sets.

It needs the provider key **and** a token key file that the operator makes, and, while Ask is on, the same folder of question types as Ask. The export dialog's **Include AI case summary** choice also needs a draft: see [Save, reopen and export](save-reopen-export.md#export).

## Assistant

The **Assistant** is a chat panel beside the canvas, for one investigation at a time. It has a full page of its own too (**Assistant** in the sidebar), and the chat is the same in both. Every answer is checked and cited before you see it, and the chat stays with the investigation until you clear it (the trash button or **Clear chat**, which asks you to confirm) or the investigation is closed, archived or deleted.

It needs the provider key and, while Ask is on, the same folder of question types as Ask.

## What you see when they are not set up

On a fresh install, and on the demo stack in this guide, there is no key. Then:

- **Ask** and **Summarize** are dimmed (they are also dimmed when the app could not read the status of the AI features). Pressing one does nothing and says, "Not available: AI is switched off, or no AI provider is configured."
- Opening the **Assistant** shows a panel that says the same thing and points you to the manual tools:

![The Assistant panel beside a canvas, reading Not available. It says the assistant is not available because AI is switched off, or no AI provider is configured for this deployment, and that the manual tools, Filters, Search, Expand and Paths, still work.](../images/guide/assistant-not-available.png)

- The **Assistant** page in the sidebar asks you to open an investigation first when none is open in your window.

This is not a fault. Ask your operator whether they want the AI features switched on; the setup steps are in [Switch the AI features on](../ai-preview.md).

## Everything you can do without them

Search, expand, filters, paths, patterns, the table, evidence and **Look for me** need no model. (An operator can switch **Look for me** off, too, and then its button is not shown.) The assistant's own panel names them: **Filters**, **Search**, **Expand** and **Paths**. [Find connections](find-connections.md) covers **Look for me**, which runs a fixed plan and says plainly that it uses no model.

## Where to go next

[The Help menu and keyboard shortcuts](help-and-shortcuts.md).
