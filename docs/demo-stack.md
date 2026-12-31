# Try the demo stack

The demo stack is a Compose file that starts Neburyx **and** two synthetic demo graphs (148,500 nodes in the banking graph) in one go. It builds the loader of those graphs from a clone of the repository, so it needs `git` and takes longer to start than the other paths. It is for evaluating Neburyx at scale and for people who work on it.

**If you only want to see Neburyx on data**, use [Try Neburyx on demo data](try-with-demo-data.md) instead: no clone, a few hundred nodes, and a throwaway Neo4j that the page starts for you.

**Warning.** The demo has no sign-in. It publishes the app on `127.0.0.1` only, so only this machine reaches it: do not change the published address. All the data is synthetic.

**Words used here.** A *source* is one graph database that Neburyx reads. The *mapping* is the file that says where it is and what its labels and properties mean. The *gate* is the one checkpoint every read goes through. A *domain pack* is a ready-made mapping for one kind of graph. An *investigation* is one saved piece of work on one source.

## Quickstart

Run Neburyx on two synthetic demo graphs, on your own machine, with the demo compose file in
`deploy/demo`. The data is synthetic: nothing in it is real. There are five steps: get the files, build
the image, fill in the settings, start the demo and open the first page. Each step says which folder to
run it in and what you should see.

### What you need

- Docker with Compose, `git` and `openssl`. Use Docker Engine 28 or later: with an older
  engine, other machines on the same network segment can reach a port published on `127.0.0.1`.
- Memory for Docker. The containers of the whole demo stack together used at most 3,911 MiB and
  4,471 MiB at their peak in two measured runs, so allow Docker more than that.
- Port 8080 free on this machine.

The image is published as `ghcr.io/neburyx/neburyx`. The steps below build it from the clone, so that
it matches the files you cloned. To use the published image instead, skip "Build the image"; after you
write `.env` in the step after it, add `NEBURYX_IMAGE=ghcr.io/neburyx/neburyx` and `NEBURYX_TAG=0.2.2`
to it.

### Get the files

**Run in:** any folder you like. The command makes a folder called `neburyx` and the second line goes
into it.

```bash
git clone https://github.com/Neburyx/neburyx neburyx
cd neburyx
```

**You should see** `Cloning into 'neburyx'...` and then your prompt again. You are now in the repository
root. Every step below starts there.

### Build the image (skip this step with the published image)

**Run in:** `neburyx`, the repository root.

```bash
docker build -f deploy/docker/Dockerfile -t neburyx .
```

**You should see** build output and no error at the end.

### Fill in the settings

**Run in:** `neburyx`, the repository root. If you opened a new terminal since the last step, change into
the folder you cloned first, or the file below is written in the wrong place. The first line of the block
moves you into `deploy/demo`, where `.env` belongs, and you stay there for the next steps.

Write a complete `.env` with random values in one step:

```bash
cd deploy/demo
[ -e .env ] && echo ".env exists; not overwritten" || ( umask 077; cat > .env <<EOF
NEBURYX_DB_ADMIN_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_MIGRATION_PASSWORD=$(openssl rand -hex 24)
NEBURYX_DB_APP_PASSWORD=$(openssl rand -hex 24)
NEBURYX_CURSOR_KEY=$(openssl rand -base64 32)
DEMO_NEO4J_PASSWORD=$(openssl rand -hex 24)
EOF
)
```

**You should see** nothing printed, and a new file `.env` in `neburyx/deploy/demo`. If the command prints
`.env exists; not overwritten`, a `.env` was already there and was left as it is.

The command refuses to touch a `.env` that already exists: Postgres sets its role passwords only when its volume is first made, so new passwords written over a running install would lock the app out of its own database, and a new cursor key would make open pages say "Start again". Changing a password after the first start is not done by this command. Never commit `.env`.

Or fill it in by hand, instead of the command above:

```bash
cd deploy/demo
cp .env.example .env
```

In the Compose folder of the clone (`deploy/demo`), make the file private with `chmod 600 .env`, open it and give each of these a value: `NEBURYX_DB_ADMIN_PASSWORD`,
`NEBURYX_DB_MIGRATION_PASSWORD`, `NEBURYX_DB_APP_PASSWORD`, `DEMO_NEO4J_PASSWORD` and
`NEBURYX_CURSOR_KEY`. Make the passwords with `openssl rand -hex 24`. Use letters and digits only for
passwords, because they are put into connection strings. Make the cursor key with
`openssl rand -base64 32`. The other settings in the file are optional.

### Start the demo

**Run in:** `neburyx/deploy/demo`.

```bash
docker compose up --wait
```

The command returns when the stack is healthy: the database, the migration, both demo graphs and the
product. Only the product is published, on `127.0.0.1`: see the warning above.

**You should see** a lot of log lines, then your prompt. The last lines say
`Container neburyx-demo-api-1 Healthy`. Two log lines of level 30 (info) that say `source.read_failed` with
`UnsupportedAdministrationCommand` are normal: they come from the check of the login's privileges, which
Neo4j Community cannot answer (see "Check the sources" below). The services that check a setting run once; Docker then lists them, under names such as
`NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes`, as `Exited (0)`: that is also normal.

If `up` stops with an error that names a service after a setting, for example `service "NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes" didn't complete successfully`, run `docker compose logs NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes` with that service's name: it says what is wrong with the setting and how to make a valid one.

### Open the first page

Open `http://127.0.0.1:8080` in a browser. If you set `NEBURYX_PORT` in `.env`, use that port instead.

**You should see** the first-run page. Its title is "Investigations", it carries the tag "No
sign-in", and its empty state says "No investigations yet". It offers one button for each demo
graph: "Open demo case · banking-demo" and "Open demo case · insurance-demo". (The first time you
open Home, a short tour may start by itself: choose "Skip tour", or see [the tour](using-neburyx.md#the-tour).)

### Open the demo case

Press "Open demo case · banking-demo". It opens an investigation that starts at the account
`AC-0002000`, and the referral `REF-DEMO-1001` is shown in its header.

### Find the accounts that share a device

The banking demo graph holds a ring of six accounts that use one device and one address. To find them,
expand outward from the starting account:

1. Select the account `AC-0002000` and press `e`, or right-click it and choose "Expand neighbors". Its
   neighbors are loaded. Two other items of the same menu are easy to mix up: "Expand by neighbor type"
   opens a short checklist of the neighbor types, and "Expand with filters…" opens the "Expand relationships"
   panel, which also lets you filter and rank what is loaded.
2. Expand the device `DV-000010` and the address `ip-00010` the same way.

**You should see** the graph show six accounts on that device and that address: `AC-0002000`, `AC-0002001`,
`AC-0002002`, `AC-0002003`, `AC-0002004` and `AC-0002005`. Every expansion from the app starts with a time
window of the last 7 days, by the time each relationship was seen. The demo places its recent activity in
the last days before the day the graph was built, so the six accounts are in the window for a few days
after a start; stop and start the demo again to move the window (see "Stop, start again and remove").

To see the links that a rule derives, select an account. In the inspector's Overview it has two "Linked Account" rows, one for
the shared device and one for the shared address, each reading "Linked Account · N · rule-derived". Press "Show" on a row to draw
those links. Derived links are dashed. Right-click one and choose "Why is this relationship here?".

### Ask why a link is there

Right-click a line between an account and the device and choose "Why is this relationship here?". Selecting a
relationship opens its evidence panel too. The "Relationship evidence" panel opens with the tabs "Evidence", "Properties" and "Source". For a stored
relationship it says "Stored relationship" and lists the source records that support it.

In the demo, the links to source records point to placeholder addresses (`records.example.test` and `events.example.test`), because the demo
has no record system, so opening one shows a load error: that is expected. With your own source, record links go to the link
template that your mapping sets.

The header of the investigation says "read-only": that is a statement of what Neburyx does, it only reads and never writes to a source. The evidence panel and its "Source" tab say what the check of the login found, the same as `test-source` reports (see "Check the sources" below): for the demo they say "Source read-only: not verified".

### A device that holds 1,000 accounts

The banking demo graph also has a device on a stop list, `DV-000000`, that 1,000 accounts use. On Home,
choose the source `banking-demo`, type `DV-000000` in "Search an entity or ID" and press "Search". The
result is listed under "Exact ID match" with a button "Open in graph". Open it, then right-click the
device and choose "Expand by neighbor type". The checklist shows "Account" with the count "1,000 · exact",
which is how many accounts the device has in all time and how that count was made. Press "Expand 1 type
(up to 25 each)".

**You should see** a bar headed "Heavy operation" ("Estimated 1,000 matches · warning threshold 500").
It does not refuse anything: it asks you to refine or to go on with a bounded limit. Press "Continue with 25".
Neburyx then loads a first page of at most 25 accounts, **from the last 7 days only**, and not all 1,000. On
the days we tried it, 8 accounts used this device in that window, so the canvas holds the device and 8
accounts, and the line above the canvas reads "9 shown · ≥ 992 not yet retrieved" (followed by the quality of the count and the entities not yet counted): the rest are not
loaded, and the number says it is a lower bound. To page through all time, open "Expand with filters…" (the
"Expand relationships" panel), set the window to "All time" and load; each page after the first is loaded
when you ask.

### Keep your work

Choose "Investigations" in the sidebar. The page lists your investigations, and the case is there with
its referral in the "Title and referral" column. The other columns are "Starting entity", "Source",
"Last edited (UTC)", "Entities / relationships" and "Actions". Each row has a button, "Actions for" and
the title, which opens a menu with "Open", "Rename", "Close", "Reopen", "Archive" and "Delete"; which of
them it offers depends on the investigation's status.

- **Close and reopen.** "Close" makes the investigation read-only. Its header then shows "Closed ·
  read-only" and says "This investigation is closed and read-only.", with a "Reopen" button.
- **Delete and restore.** "Delete" asks "Delete this investigation?" and deletes it when you choose
  "Delete investigation". Beside the "Deleted" chip on the Investigations page, the filter bar says
  "Investigations you delete now stay restorable for 30 days." The number of days can be set in
  [the mapping file](configuration.md#retention); the demo has no sign-in, so there is no console to set it. Choosing the chip lists what you deleted, each
  with a "Restore" button.
- **Export.** The "Export" button in the investigation's header opens "Export current view". Choose
  "JSON" or "CSV" and then "Download JSON" or "Download CSV". Every file begins with a header that states
  the source, the time (UTC), that the file is a partial view, how many entities are shown and how many
  are not yet retrieved (with how the count was made, and no number when it is unknown), and whether
  masking was on. "Exports are partial views, not signed evidence." A file is kept for 7 days, which is
  also a [deployment setting](configuration.md#retention).

A closed or an archived investigation can still be exported. Export is not available while the source has
changed: the button is then unavailable, and its reason reads "Not available while the source has changed."

### Check the sources

**Run in:** `neburyx/deploy/demo`.

```bash
docker compose run --rm --no-deps api test-source --name banking-demo
docker compose run --rm --no-deps api test-source --name insurance-demo
```

**You should see**, for each, the server version, a summary of the mapping, the read-only line and how the server counts
the neighbors of each entity type, and the command ends with exit code `0` for pass and warn. Keep `--no-deps`: without it
Compose starts the loaders again, which resets the graphs. The demo graphs run on Neo4j Community, which
cannot list a login's privileges, so the read-only line says "Read-only: not verified" for both. That is
expected here.

### Stop, start again and remove

**Run in:** `neburyx/deploy/demo`. Stop the stack:

```bash
docker compose stop
```

To start it again, run the start command once more. Stop the stack first: running it on a stack that
is already running starts the loaders again and resets the graphs under the running product. A new start
also builds the graphs again for the new day, which moves the 7-day window.

```bash
docker compose up --wait
```

To remove the containers and their volumes (this cannot be undone; the demo holds nothing of yours):

```bash
docker compose down -v
```

### If the stack does not start

| What you see | What to do |
|---|---|
| **Port 8080 is in use.** | Set `NEBURYX_PORT` in `.env` to a free port, start again and open that port. |
| **A setting is empty.** Compose stops and names it, for example "set NEBURYX_CURSOR_KEY in the .env file". | Fill it in and start again. |
| **A setting breaks its rule.** Compose stops before the database or the product starts, and the error at the end of its output names a service after the setting, for example `NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes`. | Run `docker compose logs NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes` with that service's name: it says what is wrong and how to make a valid value. |
| **The image step was skipped.** Compose cannot find the image called `neburyx`. | Build it as above, or set `NEBURYX_IMAGE=ghcr.io/neburyx/neburyx` and `NEBURYX_TAG=0.2.2` in `.env`. |
| **Docker does not have enough memory.** | See the figures under "What you need". |
| **A service did not become healthy.** | Run `docker compose ps` to see which one, then `docker compose logs api` with that service's name instead of `api`. |
| **`up` says a setting is empty although you filled it in.** | The `.env` was probably written in the wrong folder, because the settings step was run outside the repository root. Delete the stray `.env` where it landed, change into `neburyx`, and run the settings step again. |

