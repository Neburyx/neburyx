# Try Neburyx on demo data

Path B. You have installed Neburyx but have no graph to point it at yet. This page gives you one: a few hundred made-up nodes that you load into a **throwaway** Neo4j with one script. Then it walks you through the data in the app. Nothing here is real, and nothing here touches a Neo4j of your own.

You need no clone of the repository. You do four things: start a throwaway Neo4j, load the demo data into it, point Neburyx at it, and open the app.

**Before you start.**

- Neburyx runs, from [path A, steps 1 to 4 of the install guide](install.md#install-without-cloning-the-repository). The folder you made there, `neburyx-install`, is the **Compose folder**. Every command on this page runs in it.
- Docker, `curl` and `openssl`, as in the install guide.
- Room for one more image: the Neo4j image is about 1 GB.
- This is for a fresh install. Step 4 replaces the mapping file `config/neburyx.yaml`. If you already connected a Neo4j of your own, copy that file somewhere first.

**Words used here.** A **throwaway Neo4j** is a database for trying only: it keeps nothing when you remove it. The **script** is a file of statements that `cypher-shell`, the Neo4j command line, runs to create the data. A **pack** is a ready-made mapping for one kind of graph; this page uses one of two, banking fraud or insurance claims. The **mapping** is the file that tells Neburyx what the labels and properties of the graph mean. A **source** is one Neo4j database that Neburyx reads. An **investigation** is one saved piece of work on one source. [The install guide](install.md#words-used-in-this-guide) says more.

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

**You should see** nothing printed. These two lines set shell variables that the next steps use, so use the **same terminal** until you reach the end of the page. If you open a new one, run your two lines again, and read [If something goes wrong](#if-something-goes-wrong) for the password.

## Step 2. Start a throwaway Neo4j

**Run in:** the Compose folder.

```bash
NEO4J_PW=$(openssl rand -hex 16)
docker run -d --name "$GRAPH" --network neburyx_default -e NEO4J_AUTH="neo4j/$NEO4J_PW" neo4j:5.26
until docker exec "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" "RETURN 1" >/dev/null 2>&1; do sleep 2; done
echo "Neo4j is ready"
```

**You should see** a long container ID, then, after the first download and about half a minute of start-up, `Neo4j is ready`.

What the lines do:

- `NEO4J_PW` is a random password for this database. It lives in your terminal and, in step 4, in `source.env`.
- `--name "$GRAPH"`: the pack's mapping reaches its Neo4j at `bolt://demo-banking-graph:7687` (banking) or `bolt://demo-insurance-graph:7687` (insurance), so the container must have that name.
- `--network neburyx_default` puts the container on the network that your install made, so the app can reach it. Nothing is published to your machine.
- `neo4j:5.26` is the Neo4j image that the repository's own demo and tests use. It is for **trying only**: it has no volume, so removing the container removes the data. Do not use it for real data.

## Step 3. Load the demo data

**Run in:** the Compose folder. This downloads the script and runs it inside the throwaway Neo4j:

```bash
curl -fsSL -o demo-data.cypher https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.0/tools/demo-graph/seeds/$PACK.cypher
docker exec -i "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" < demo-data.cypher
docker exec "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" "MATCH (n) RETURN count(n) AS nodes"
```

**You should see** nothing from the second line, which takes a few seconds, and then:

```text
nodes
192
```

for the banking pack, or `266` for the insurance pack. The script was made by the repository's generator from a small definition, so it is the same every time; the dates in it are written as distances from the moment you run it, so the newest records are as new as your run.

You can run the script again: it merges nodes and relationships by their IDs, so a second run adds nothing and moves the dates to the new time. It writes nothing but the nodes and relationships of the pack and the constraints and indexes the app needs. If you cannot use `curl`, [the page of copies](demo-seed.md) holds the script in full to copy and paste. The password is visible to other users of this machine for the moment the command runs, which is why this is for a throwaway database only.

## Step 4. Point Neburyx at it

**Run in:** the Compose folder. The first line replaces the sample mapping with the pack's mapping, the second writes the login of the throwaway Neo4j into `source.env` (the mapping names it as `DEMO_NEO4J_USER` and `DEMO_NEO4J_PASSWORD`, and holds no password), and the third applies both:

```bash
curl -fsSL -o config/neburyx.yaml https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.0/domain-packs/$PACK/neburyx.yaml
( umask 077; touch source.env ) && chmod 600 source.env && printf 'DEMO_NEO4J_USER=neo4j\nDEMO_NEO4J_PASSWORD=%s\n' "$NEO4J_PW" >> source.env
docker compose up --wait
```

**You should see** the `api` service restart and the command return to your prompt. Check the source:

```bash
curl http://127.0.0.1:8080/v1/sources
```

**You should see** one source, `banking-demo` or `insurance-demo`, with `"state":"connected"` and `"synthetic":true`. Its `readOnlyCheck` is `not-verified`: Neo4j Community cannot list the privileges of a login, so Neburyx cannot prove that this login is read-only. It still only reads. If you set `NEBURYX_PORT`, use that port.

## Step 5. Open the app

Open `http://127.0.0.1:8080/search` in a browser. If you set `NEBURYX_PORT`, use that port.

**You should see** a page titled "Search results" with a search box, and a line that says `Searches only configured, indexed properties in banking-demo.` (or `insurance-demo`). The first page, `http://127.0.0.1:8080`, still says "No investigations yet" and "No source of your own connected": the app counts a source marked synthetic as not your own, and offers no search there until you have an investigation. Use the search page.

## Walk through the banking data

These are things the data was made to hold. Each is a question an investigator asks of a graph.

**1. Start from an account.** In the search box, type `AC-0000050` and press Enter. **You should see** one result under "Exact ID match (1)": `Account AC-0000050`. Choose **Open in graph**. The graph holds that one account.

**2. Expand it.** Click the account, then press `e` (or right-click it and choose **Expand neighbors**). **You should see** its devices, addresses and payments appear, joined by lines named for what they are (`USES_DEVICE`, `CONNECTS_FROM`, `INITIATED`). In the inspector, on the right, the **Overview** lists its relationship ends by type: 2 devices, 2 addresses and 11 transactions, each labelled `exact`. The line at the top left, for example `14 shown · ≥ 2 not yet retrieved`, says that something is left out. An expansion from the right-click menu reads only relationships seen in the last 7 days, so older ones stay out until you ask for them: **Expand by type** has a window field with **All time**. Nothing is hidden: the line says what is not retrieved and how it counted.

**3. A group that shares a device.** Six accounts, `AC-0000050` to `AC-0000055`, use one device, `DV-000010`, and one address, `ip-00010`. Search `DV-000010`, choose **Open in graph**, select the device and press `e`. **You should see** the six accounts around it. That is a group that shares a device: the sign that Neburyx's `shared-device` rule looks for. In the first account's inspector, the lines that start `Linked Account` and say `rule-derived` count the accounts reached through a shared device or address; a dashed line in the graph is derived by a rule, a solid one is stored in the source.

**4. A hub with more links than a page.** Forty accounts use one device, `DV-000000`, which the data marks as shared. Search `DV-000000`, open it in the graph and select it. The line at the top left reads `1 shown · 40 not yet retrieved (exact)`: the count of 40 is exact. Press `e`. **You should see** `26 shown · ≥ 15 not yet retrieved`: Neburyx loaded one page of 25 accounts, said that at least 15 more are left, and did not fetch all forty. It never loads a whole neighborhood.

**5. A loop of transfers.** `AC-0000040` sends to `AC-0000041`, which sends to `AC-0000042`, which sends back to `AC-0000040`, within one hour. Search `AC-0000040`, open it in the graph, select it and press `e`. **You should see** `TRANSFERRED_TO` lines to `AC-0000041` and from `AC-0000042`. Select `AC-0000041` and press `e` to see the line on to `AC-0000042`: the three accounts form a loop.

**6. Ask why a link is there.** Right-click any line and choose **Why is this relationship here?**. **You should see** the **Relationship evidence** panel with the source record behind a stored relationship (for the `USES_DEVICE` lines, an ID that starts `SRC-UD-`), or the rule behind a derived one. The link to the record uses `events.example.test`, a name that is not real, so it opens nothing.

**7. Keep your work.** Choose **Save** in the investigation's header. The investigation is stored in Neburyx's own database and appears on the **Investigations** page. It stores which items are shown and your notes, not the data.

## Walk through the insurance data

1. Search `CT-00010` and open the claimant in the graph, then expand it. **You should see** its claims, its address and its phone. Three groups of four claimants share an address each: `CT-00010` to `CT-00013` live at `AD-00020`, `CT-00014` to `CT-00017` at `AD-00021`, `CT-00018` to `CT-00021` at `AD-00022`. Two groups of four share a phone: `CT-00010` to `CT-00013` reach `+1-555-000005` and `CT-00014` to `CT-00017` reach `+1-555-000006`.
2. A hub with more links than a page: thirty claimants, `CT-00020` to `CT-00049`, reach one phone, `+1-555-000000`, which the data marks as shared. Search `+1-555-000000`, open it, select it and press `e`. **You should see** a page of 25 claimants and a line that says more are not retrieved.
3. Claims carry dates in the last weeks (`filedOn`), so a question about recent filings finds data.

## If something goes wrong

| What you see | What it means and what to do |
|---|---|
| `curl` fails with `404` or `The requested URL returned error: 404` | The tag in the address (`v0.2.0`) names a release that does not hold the file. Use [the page of copies](demo-seed.md): save its blocks as `demo-data.cypher` and `config/neburyx.yaml`. |
| `docker: Error response ... network neburyx_default not found` | The install is not running, or its project has another name. Start it (`docker compose up --wait`), or list the networks with `docker network ls` and use the one that ends `_default` and belongs to your install. |
| `Conflict. The container name ... is already in use` | An earlier try left the container. Remove it (`docker rm -f "$GRAPH"`) and run step 2 again. |
| Step 2 waits for more than two minutes | Look at `docker logs "$GRAPH"`. Docker may be out of memory: give it more. |
| `The client is unauthorized due to authentication failure` | `NEO4J_PW` is not the password of the container: you opened a new terminal. Read it back with `NEO4J_PW=$(grep '^DEMO_NEO4J_PASSWORD=' source.env \| cut -d= -f2)` if step 4 is done, or remove the container and start again from step 2. |
| `/v1/sources` lists the source with `"state":"unavailable"` | `stateReason` says why. `unreachable`: the app cannot reach the container; check that `docker network inspect neburyx_default` lists it, and that `GRAPH` is the name in the mapping's `uri`. `authentication`: the login in `source.env` is not the container's password; see the row above. |
| `/v1/sources` lists no source | The `api` service did not restart. Run `docker compose up --wait` in the Compose folder again, and read `docker compose logs api`. |
| The search finds nothing for `AC-0000050` | The script did not load: run the count in step 3 again. |
| After a few days the expansions load fewer relationships | The dates are distances from the time you ran the script, and the expansion reads 7 days. Run step 3's script again to move them. |

## Clean up

**Run in:** the Compose folder. This removes the throwaway Neo4j and its data, puts the sample mapping back and restarts the app:

```bash
docker rm -f "$GRAPH"
curl -fsSL -o config/neburyx.yaml https://raw.githubusercontent.com/Neburyx/neburyx/v0.2.0/deploy/compose/config/neburyx.example.yaml
docker compose up --wait
```

Then delete the two `DEMO_NEO4J_` lines from `source.env` and the file `demo-data.cypher`. Your saved investigations stay in Neburyx's database; they belong to a source that no longer exists.

## A bigger demo

[The demo stack](demo-stack.md) starts Neburyx and two larger synthetic graphs together. It needs a clone of the repository.
