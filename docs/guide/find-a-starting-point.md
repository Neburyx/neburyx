# Find and open a starting point

Every investigation begins with one thing you already know: an account number, a device, a name, a referral. You search for it, choose it, and Neburyx opens a canvas with that one item on it.

## Search

There are two ways in:

- Type in the search box on **Home**, then press Enter or choose **Search**.
- The search page itself is at `/search` on your Neburyx address. The box on **Home** shows a `⌘K` hint beside it. If your operator has connected more than one source, choose the source first: a search reads one source at a time.

Try `AC-0000050`, an account in the demo data.

![The search results page for AC-0000050. A filter panel on the left lists entity types and match modes, each with a count labelled exact. The results show one group, Exact ID match (1), holding Account AC-0000050 with its status, kind and opening date, the note Matches AC-0000050 in accountId, and an Open in graph link.](../images/guide/search-results.png)

Some things to know about what you searched:

- **Only some properties are searched.** Neburyx searches the properties your operator listed as searchable in the mapping, and only those, and only where the source has an index for them. In the demo data that is, for example, an account's ID and holder name, a customer's ID and name, a device's fingerprint and a payment's ID. If a search finds nothing, you may be searching a value that is not indexed. The page says **No matching entities** and suggests another indexed property. If it says that no property of the source is configured for search, nothing could be searched at all: ask your operator.
- **Searching never changes anything.** The page says so: **Your graph stays unchanged.**
- **An exact ID is the best start.** If you only know part of a value, see the next section.

## How the results are grouped

Results come in groups, so you can see why each one matched. A group appears only when it has something in it.

- **Exact ID match**: an item whose searchable property matches the text you typed exactly. Most often that is its ID.
- **Matches that start with the text**: items whose value begins with what you typed (an item that already matched exactly is not repeated here). A name works this way. In the demo data, `Orla` finds three accounts and two customers whose names begin with it.
- **Related records** (the filter panel calls them **Referenced ID**): items that refer to the ID you typed. An item can appear here and in **Exact ID match** too.
- **Evidence records**: source records that support a relationship (see below).

![Search results for Orla. The group Matches that start with the text (5) lists three accounts, Account AC-0000000, AC-0000037 and AC-0000042, each with Matches Orla in holderName, and two customers, Orla Fenn and Orla Park, each with Matches Orla in fullName. Each row has an Open in graph link.](../images/guide/search-starts-with.png)

The panel on the left filters the results by **Entity type** and by **Match mode**. Every number in it says how sure it is. A search for a short prefix such as `AC-00000` shows **≥ 25 · lower bound**: at least 25 matches, and Neburyx stopped counting there. A more specific search may return fewer matches, and then the count can be exact.

While personal data is masked (see [Read the canvas](read-the-canvas.md#hide-sensitive-values)), masked properties such as a name are not searched at all, and matches that only start with the text are not searched. Search an identifier that is not sensitive, such as an account ID, or, where your access allows it, turn masking off.

### Searching by a source record

A relationship can carry the ID of the source record that supports it. Type that ID to find the relationship. In the demo data, search `SRC-UD-0000060`:

![Search results for SRC-UD-0000060. The result group is Evidence records, Supporting relationships (1). It lists a USES_DEVICE relationship from an Account to a Device, with the record SRC-UD-0000060, a note that the rule shared-device version 1 uses this relationship type, and a View evidence link.](../images/guide/search-evidence-record.png)

Choose **View evidence** to see the relationship and the records behind it. [Evidence](evidence.md) explains that panel.

## Open it in the graph

Choose **Open in graph** next to the result you want. Neburyx starts a new investigation and shows the canvas with that single item on it.

![The canvas right after opening Account AC-0000050. One item sits in the middle. The line at the top left says 1 entity, 0 relationships, loaded, exact, and 1 shown, 15 not yet retrieved (exact). A panel on the right, the inspector, shows the account's properties and its relationship counts by type.](../images/guide/graph-start.png)

Nothing else is loaded yet. That is on purpose. The line at the top left tells you the account has **15 not yet retrieved**, and that this count is **exact**. For a short moment after opening it may say only `more not yet retrieved` with no number, because Neburyx has not yet read the count. The number fills in a little later, and selecting the account helps it along. [Read the canvas](read-the-canvas.md) explains every part of this screen.

Every investigation you open is listed right away on the **Investigations** page, and the header and Home's **Recent** list mark it **Unsaved** until you save it. Neburyx keeps a draft as you work. [Save, reopen and export](save-reopen-export.md) says how that works and how to keep a named copy.

## Other ways to start

- **Open a deep link.** On the regular **Home** page (the dashboard you get after your first investigation, in this demo), choose **Open a deep link**. You can paste a link, or give a **Source**, an **Entity type** (the type name from the mapping, such as `account`) and a **Stable ID**, and optionally a **Case reference**. A case reference is your own label for the referral, such as a case or ticket number. It is shown next to the title of the investigation. An address looks like `/<source>/entity/<entity type>/<stable ID>`, with `?caseRef=<reference>` at the end when there is a case reference. Opening a link starts an investigation on that item. If you give a case reference and you already have an open investigation for the same source, item and case reference, Neburyx resumes that one instead.
- **Start from a pattern.** The **Patterns** page and the pattern cards on the regular Home page start from a built-in way of looking, such as shared devices. [Find connections](find-connections.md#patterns) covers them.
- **Reopen your work.** Choose an investigation under **Recent** on Home, or on the **Investigations** page. Searching again and choosing **Open in graph** starts a new investigation.

## Where to go next

[Read the canvas](read-the-canvas.md).
