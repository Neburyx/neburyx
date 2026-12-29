# Try Neburyx on demo data

Path B. You have installed Neburyx but have no graph to point it at yet. This page gives you one: a few hundred made-up nodes that you load into a **throwaway** Neo4j with one script. Then it walks you through the data in the app. Nothing here is real, and nothing here touches a Neo4j of your own.

You need no clone of the repository. You do four things: start a throwaway Neo4j, load the demo data into it, point Neburyx at it, and open the app.

**Before you start.**

- Neburyx runs, from steps 1 to 4 of [path A of the install guide](install.md#install-without-cloning-the-repository). They need no Neo4j. The folder you made there, `neburyx-install` in your home folder, is the **Compose folder**. Every command on this page runs in it: in a new terminal, start with `cd ~/neburyx-install`.
- As installed, the app has no sign-in and answers on `127.0.0.1` only, so only this machine reaches it ([Loopback only](install.md#loopback-only) shows how to check). Nothing on this page changes that, and all the data is made up.
- Docker, `curl` and `openssl`, as in the install guide.
- Room for one more image: the Neo4j image is about 1 GB.
- **A fresh install with the standard settings.** Use this page only on the install you made in steps 1 to 4 of path A and have not changed: no source of your own yet, no sign-in, no AI settings and no custom mapping folder. Step 4 replaces the mapping file `config/neburyx.yaml` (it keeps the sample as `neburyx.yaml.before`, and the clean-up puts it back). If your install holds anything of yours, do not use it for this page.

**Words used here.** A **throwaway Neo4j** is a database for trying only: it keeps nothing when you remove it. The **script** is a file of statements that `cypher-shell`, the Neo4j command line, runs to create the data. A **pack** is a ready-made mapping for one kind of graph; this page uses one of two, banking fraud or insurance claims. The **mapping** is the file that tells Neburyx what the labels and properties of the graph mean. A **source** is one graph database that Neburyx reads. An **investigation** is one saved piece of work on one source. [The install guide](install.md#words-used-in-this-guide) says more.

## Step 1. Choose a pack

**Run in:** the Compose folder, `neburyx-install`.

For the banking pack (accounts, devices, addresses, payments), run:

```bash
PACK=banking-fraud
GRAPH=demo-banking-graph
```

For the insurance pack (claims, claimants, phones, addresses), run these two lines instead:

```bash
PACK=insurance-claims
GRAPH=demo-insurance-graph
```

**You should see** nothing printed. These two lines set shell variables that the next steps use, so use the **same terminal** until you reach the end of the page. If you open a new one, `cd ~/neburyx-install`, run your two lines again, and read [If something goes wrong](#if-something-goes-wrong) for the password.

## Step 2. Start a throwaway Neo4j

**Run in:** the Compose folder.

```bash
NET=$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$(docker compose ps -q api)")
echo "network: $NET"
```

**You should see** `network: neburyx_default`. It is the network of your install (another name only if you set `COMPOSE_PROJECT_NAME`). If it prints nothing after `network:`, the install is not running: start it (`docker compose up --wait`) and run the block again. Then start Neo4j:

```bash
NEO4J_PW=$(openssl rand -hex 16); READY=no
if docker run -d --name "$GRAPH" --network "$NET" -e NEO4J_AUTH="neo4j/$NEO4J_PW" neo4j:5.26; then
  for i in $(seq 1 45); do docker exec "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" "RETURN 1" >/dev/null 2>&1 && READY=yes && break; sleep 2; done
fi
echo "Neo4j ready: $READY"
```

**You should see** a long container ID, then, after the first download and about half a minute of start-up, `Neo4j ready: yes`. If `docker run` printed an error (for example that the name is in use), no readiness check runs and the last line says `Neo4j ready: no`: read the error and see [If something goes wrong](#if-something-goes-wrong). If the line says `no` after about two minutes and `docker run` printed no error, run `docker logs "$GRAPH"` to see why, then wait and check again with this (it prints the result, like the block above):

```bash
READY=no; for i in $(seq 1 45); do docker exec "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" "RETURN 1" >/dev/null 2>&1 && READY=yes && break; sleep 2; done; echo "Neo4j ready: $READY"
```

Do not go on until it says `yes`.

What the lines do:

- `NEO4J_PW` is a random password for this database. It lives in your terminal and, in step 4, in `source.env`.
- `--name "$GRAPH"`: the pack's mapping reaches its Neo4j at `bolt://demo-banking-graph:7687` (banking) or `bolt://demo-insurance-graph:7687` (insurance), so the container must have that name.
- `--network "$NET"` puts the container on the network that your install made, so the app can reach it. Nothing is published to your machine.
- `neo4j:5.26` is the Neo4j image that the repository's own demo and tests use. It is for **trying only**: it has no password you chose and no backup. The image keeps its data in volumes of its own, and the clean-up step removes them together with the container (`docker rm -fv`). Do not use it for real data.

## Step 3. Load the demo data

**Run in:** the Compose folder. This downloads the script, runs it inside the throwaway Neo4j and counts the nodes. Each command runs only if the one before it worked:

```bash
curl -fsSL -o demo-data.cypher https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.2/tools/demo-graph/seeds/$PACK.cypher \
  && docker exec -i "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" < demo-data.cypher \
  && docker exec "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" "MATCH (n) RETURN count(n) AS nodes"
```

**You should see** nothing from the load itself, which takes a few seconds, and then:

```text
nodes
192
```

for the banking pack, or `266` for the insurance pack. Go on only when the count is right. The script was made by the repository's generator from a small definition, so it is the same every time; the dates in it are written as distances from the moment you run it, so the newest records are as new as your run.

You can run the script again against this throwaway database: it merges every node by its ID, and every relationship by its ID or, where the pack gives that type none, by its two ends, so a second run adds nothing and moves the dates to the new time. It writes nothing but the nodes and relationships of the pack and the constraints and indexes the app needs. **Run it only on an empty throwaway database like this one**, never on a Neo4j of your own: it would change any record that has one of its IDs. If you cannot use `curl`, [the page of copies](demo-seed.md) holds the script in full to copy and paste. The password is visible to other users of this machine for the moment the command runs, which is why this is for a throwaway database only.

## Step 4. Point Neburyx at it

**Run in:** the Compose folder. The first line replaces the sample mapping with the pack's mapping, the second writes the login of the throwaway Neo4j into `source.env` (the mapping names it as `DEMO_NEO4J_USER` and `DEMO_NEO4J_PASSWORD`, and holds no password), and the third applies both:

```bash
{ [ -e neburyx.yaml.before ] || { cp config/neburyx.yaml neburyx.yaml.before.part && mv neburyx.yaml.before.part neburyx.yaml.before; }; } \
  && curl -fsSL -o config/neburyx.yaml https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.2/domain-packs/$PACK/neburyx.yaml \
  && ( umask 077; T=; touch source.env && T=$(mktemp ./.env.XXXXXX) \
    && { awk '!/^DEMO_NEO4J_/' source.env > "$T" && printf 'DEMO_NEO4J_USER=neo4j\nDEMO_NEO4J_PASSWORD=%s\n' "$NEO4J_PW" >> "$T" && mv "$T" source.env; } \
    || { [ -z "$T" ] || rm -f "$T"; false; } ) \
  && docker compose up --wait --force-recreate api
```

The first line keeps the sample mapping as `neburyx.yaml.before` in the Compose folder, outside `config/` (a copy made earlier is left alone, so you can run the step again; a copy that was cut short never gets that name), and every later line runs only if the one before it worked. The `source.env` line keeps anything already in the file, replaces earlier demo lines, ends the last line it keeps with a line break so the new lines never join it, works in a private temporary file of its own (`.env.XXXXXX`, made by `mktemp`, which it removes on failure) and leaves `source.env` as it was if anything fails. The last line recreates the `api` service, because Compose does not notice a change inside the mounted mapping file by itself.

**You should see** the `api` service restart and the command return to your prompt. Check the source:

```bash
curl http://127.0.0.1:8080/v1/sources
```

(Without `curl`, open `http://127.0.0.1:8080/v1/sources` in a browser.) **You should see** one item, `banking-demo` or `insurance-demo`, with `"state":"connected"` and `"synthetic":true`, and inside its `lastTest` the line `"readOnlyCheck":"not-verified"`. If `lastTest` is `null`, wait a few seconds and ask again. `not-verified` is expected here: Neo4j Community cannot list the privileges of a login, so Neburyx cannot prove that this login is read-only. It still only reads. If you set `NEBURYX_PORT`, use that port.

## Step 5. Open the app

Open `http://127.0.0.1:8080/search` in a browser. If you set `NEBURYX_PORT`, use that port.

**You should see** a page titled "Search results" with a search box, and a line that says `Searches only configured, indexed properties in banking-demo.` (or `insurance-demo`). The first page, `http://127.0.0.1:8080`, still says "No investigations yet" and "No source of your own connected": the app counts a source marked synthetic as not your own. That page has a search box for the demo source, which opens the same search page; or open the search page as above.

## Walk through the banking data

These are things the data was made to hold. Each is a question an investigator asks of a graph. Each example starts a **new investigation**: open `http://127.0.0.1:8080/search` again (the first page shows the first-run text while your only source is synthetic), type the ID and choose **Open in graph**. The first example says each step; the later ones say only what differs.

**1. Start from an account.** In the search box, type `AC-0000050` and press Enter. **You should see** one result under "Exact ID match (1)": `Account AC-0000050`. Choose **Open in graph**. The graph holds that one account.

**2. Expand it.** Click the account, then press `e` (or right-click it and choose **Expand neighbors**). **You should see** its devices, addresses and payments appear, joined by lines named for what they are (`USES_DEVICE`, `CONNECTS_FROM`, `INITIATED`). In the inspector, on the right, the **Overview** lists its relationship ends by type: 2 devices, 2 addresses and 11 transactions, each labelled `exact`. The line at the top left, for example `14 shown · ≥ 2 not yet retrieved (lower bound · …)`, says that something is left out; the figures you see depend on the day. An expansion reads a relationship type that has an observed time in the mapping (`USES_DEVICE`, `CONNECTS_FROM`, `INITIATED` and `TRANSFERRED_TO` in this pack) only for the last 7 days, so older records of those types stay out until you ask for them: **Expand with filters…** has a window field with **All time**. Types with no observed time (`HOLDS_ACCOUNT`, `PAID_TO`) are not limited. Nothing is hidden: the line says what is not retrieved and how it counted.

**3. A group that shares a device.** Six accounts, `AC-0000050` to `AC-0000055`, use one device, `DV-000010`, and one address, `ip-00010`. Search `DV-000010`, choose **Open in graph**, select the device and press `e`. **You should see** the six accounts around it. That is a group that shares a device: the sign that Neburyx's `shared-device` rule looks for. In the first account's inspector, the lines that start `Linked Account` and say `rule-derived` count the accounts reached through a shared device or address; a dashed line in the graph is derived by a rule, a solid one is stored in the source. To see the group from the account's side, open `AC-0000050` as in example 2, select it and press **Show** next to `Linked Account · 7 · rule-derived (shared-device)` in the inspector: it draws the seven accounts that share a device with it (the other five of the group, and two that use another device it uses).

**4. A hub with more links than a page.** Forty accounts use one device, `DV-000000`, which the data marks as shared. Search `DV-000000`, open it in the graph and select it. The line at the top left reads `1 shown · 40 not yet retrieved (exact)`: the count of 40 is exact. Press `e`. **You should see** a line like `26 shown · ≥ 15 not yet retrieved (lower bound · …)`: Neburyx loaded one page of 25 accounts and said that at least 15 more are left. It expands in pages and never fetches an unbounded neighborhood.

**5. A loop of transfers.** `AC-0000040` sends to `AC-0000041`, which sends to `AC-0000042`, which sends back to `AC-0000040`, within one hour. Search `AC-0000040`, open it in the graph, select it and press `e`. **You should see** `TRANSFERRED_TO` lines to `AC-0000041` and from `AC-0000042`. Select `AC-0000041` and press `e` to see the line on to `AC-0000042`: the three accounts form a loop.

**6. Ask why a link is there.** Open `AC-0000050` in a new investigation and expand it as in example 2. Right-click one of its `USES_DEVICE` lines and choose **Why is this relationship here?**. **You should see** the **Relationship evidence** panel: `Stored relationship`, the sentence "The source records this USES_DEVICE relationship from Account AC-0000050 to DV-000010." (or the other device), and under **Supporting source records** an ID that starts `SRC-UD-`. The link on that ID uses `events.example.test`, a name that is not real, so it opens nothing. In this data the `USES_DEVICE` and `CONNECTS_FROM` records carry such an ID; the other relationship types do not.

**7. Keep your work.** Choose **Save** at the top right of the investigation. A dialog **Save investigation** opens with a name already filled in; keep it or type your own (no customer names), and choose **Save investigation**. **You should see** the header change from `Unsaved` to `Saved` with a time in UTC, and the investigation on the **Investigations** page. It is stored in Neburyx's own database and holds which items are shown, your filters and your notes, not the data.

## Walk through the insurance data

Each example starts a new investigation: open `http://127.0.0.1:8080/search` again for each.

1. Search `CT-00010`, open the claimant in the graph, select it and press `e`. **You should see** its address and its two phones, and the claims it filed in the last 7 days: it has three claims in all, and the 7-day window leaves out those filed earlier (use **Expand with filters…** and **All time** to read them). Three groups of four claimants share an address each: `CT-00010` to `CT-00013` live at `AD-00020`, `CT-00014` to `CT-00017` at `AD-00021`, `CT-00018` to `CT-00021` at `AD-00022`. Two groups of four share a phone: `CT-00010` to `CT-00013` reach `+1-555-000005` and `CT-00014` to `CT-00017` reach `+1-555-000006`.
2. A hub with more links than a page: thirty claimants, `CT-00020` to `CT-00049`, reach one phone, `+1-555-000000`, which the data marks as shared. Search `+1-555-000000`, open it, select it and press `e`. **You should see** a page of 25 claimants and a line that says more are not retrieved.
3. Claims carry dates in the last weeks (`filedOn`), so a question about recent filings finds data.

## If something goes wrong

| What you see | What it means and what to do |
|---|---|
| `docker run` fails with `Conflict. The container name ... is already in use` | The names are `demo-banking-graph` and `demo-insurance-graph`. If an earlier try of this page left the container, remove it with `docker rm -fv "$GRAPH"` and run step 2 again. If you did not start it from this page, do not remove it: it is someone else's. Stop here and use path A with your own graph database, or ask whoever owns it. |
| `curl` fails with `404` or `The requested URL returned error: 404` | The tag in the address (`v0.2.2`) names a release that does not hold the file. Use [the page of copies](demo-seed.md): save its blocks as `demo-data.cypher` and `config/neburyx.yaml`. |
| `docker: Error response ... network neburyx_default not found` | The install is not running, or its project has another name. Start it (`docker compose up --wait`), or list the networks with `docker network ls` and use the one that ends `_default` and belongs to your install. |
| Step 2 waits for more than two minutes | Look at `docker logs "$GRAPH"`. Docker may be out of memory: give it more. |
| `The client is unauthorized due to authentication failure` | `NEO4J_PW` is not the password of the container: you opened a new terminal. Read it back with `NEO4J_PW=$(grep '^DEMO_NEO4J_PASSWORD=' source.env \| cut -d= -f2)` if step 4 is done, or remove the container and start again from step 2. |
| `/v1/sources` lists the source with `"state":"unavailable"` | `stateReason` says why. "The source could not be reached.": the app cannot reach the container; check that `docker network inspect "$NET"` lists it, and that `GRAPH` is the name in the mapping's `uri`. "The source refused the sign-in.": the login in `source.env` is not the container's password; see the row above. "The credentials named in the mapping are not set.": `source.env` lacks the two `DEMO_NEO4J_` lines; run step 4 again. |
| `/v1/sources` lists no source | The `api` service did not restart with the new mapping. Run `docker compose up --wait --force-recreate api` in the Compose folder, and read `docker compose logs api`. |
| `docker compose logs api` shows an info line (level 30) `source.read_failed` with `UnsupportedAdministrationCommand` | Expected, and harmless: the throwaway Neo4j is a Community server, which refuses the start check's request for the login's privileges, so the source shows `not-verified`. |
| The search finds nothing for `AC-0000050` | The script did not load: run the count in step 3 again. |
| After a few days the expansions load fewer relationships | The dates are distances from the time you ran the script, and the expansion reads 7 days. Run step 3's script again to move them. |

## Ask a question of this data (optional)

With an Anthropic key, Ask can answer a question such as "Which accounts use the same device as account AC-0000050?" on this data. [Ask on the demo data of path B](ai-preview.md#ask-on-the-demo-data-of-path-b-no-clone) gives the files and the steps; nothing on this page needs a key.

## Clean up

**Run in:** the Compose folder, in the terminal where `GRAPH` is set (or set it again as in step 1). If you did the optional Ask section, first remove the question files it made (Ask refuses a folder for a source that no longer exists):

```bash
rm -rf config/ask/banking-demo config/ask/insurance-demo
```

Then put the sample mapping back, remove the demo login from `source.env` (and, if you did the optional Ask section, its AI settings, so that the next source you connect does not meet an Ask folder it does not have), recreate the app and, last, remove the throwaway Neo4j with its data and the copies of the demo files. Each line runs only if the one before it worked, and the copy of the sample mapping is the last thing removed, so you can run the block again if a line fails:

```bash
cp neburyx.yaml.before config/neburyx.yaml \
  && ( umask 077; T=; touch source.env && T=$(mktemp ./.env.XXXXXX) \
    && { awk '!/^(DEMO_NEO4J_|NEBURYX_ASK_|NEBURYX_SUMMARY_TOKEN_KEY_FILE=)/' source.env > "$T" && mv "$T" source.env; } \
    || { [ -z "$T" ] || rm -f "$T"; false; } ) \
  && docker compose up --wait --force-recreate api \
  && docker rm -fv "$GRAPH" \
  && rm -f demo-data.cypher neburyx.yaml.before
```

If the `cp` line says that `neburyx.yaml.before` does not exist, step 4 never replaced the mapping, so there is nothing to put back: remove only the throwaway Neo4j and the script, with `docker rm -fv "$GRAPH" && rm -f demo-data.cypher`. If step 4 replaced the mapping and the copy is gone, put your mapping back by hand (the sample is the third block of [the page of copies](compose-template.md#3-configneburyxyaml)). **You should see** the command return to your prompt; `curl http://127.0.0.1:8080/v1/sources` then answers with an empty list of items. Your saved investigations stay in Neburyx's database; they belong to a source that no longer exists.

## A bigger demo

[The demo stack](demo-stack.md) starts Neburyx and two larger synthetic graphs together. It needs a clone of the repository.
