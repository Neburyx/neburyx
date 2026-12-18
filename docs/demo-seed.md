# Try Neburyx on demo data: the files to copy

This page holds the files of [Try Neburyx on demo data](try-with-demo-data.md) in full, for a reader who prefers to copy and paste instead of downloading. Read that page first for what you need and what to expect. Use this page when `curl` is not available, or when a download fails.

**Words used here.** A *mapping* is the file that tells Neburyx how a graph is laid out and where its Neo4j is. A *script* is a file of statements that `cypher-shell` runs to create the data. A *pack* is a ready-made mapping for one kind of graph.

**What to do.** Do steps 1 and 2 of [Try Neburyx on demo data](try-with-demo-data.md) first, in the same terminal. Then, in the Compose folder (`neburyx-install`):

1. Keep the sample mapping, once: `[ -e neburyx.yaml.before ] || { cp config/neburyx.yaml neburyx.yaml.before.part && mv neburyx.yaml.before.part neburyx.yaml.before; }`.
2. Choose a pack. Save its script as `demo-data.cypher` in the Compose folder and its mapping as `config/neburyx.yaml`, from the blocks below. Use a plain-text editor, not a word processor.
3. Load the script and count the nodes (the commands of step 3 without the download). Each line runs only if the one before it worked. You should see `192` for the banking pack and `266` for the insurance pack:

```bash
docker exec -i "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" < demo-data.cypher \
  && docker exec "$GRAPH" cypher-shell -u neo4j -p "$NEO4J_PW" "MATCH (n) RETURN count(n) AS nodes"
```

4. Write the login and apply the mapping (the commands of step 4 without the download), then go on with step 4's check:

```bash
( umask 077; touch source.env && T=$(mktemp ./.env.XXXXXX) \
    && { awk '!/^DEMO_NEO4J_/' source.env > "$T" && printf 'DEMO_NEO4J_USER=neo4j\nDEMO_NEO4J_PASSWORD=%s\n' "$NEO4J_PW" >> "$T" && mv "$T" source.env; } \
    || { [ -z "${T:-}" ] || rm -f "$T"; false; } ) \
  && docker compose up --wait --force-recreate api
```

The blocks are checked against the files of the repository by a test, so they are the files of the release that [Install](install.md#install-without-cloning-the-repository) names. The scripts are the output of the repository's generator.

## The banking pack

### `demo-data.cypher` for the banking-fraud pack

Save as `demo-data.cypher` in the Compose folder. **Change nothing.** It makes 192 nodes of made-up data. Run it as [step 3](try-with-demo-data.md#step-3-load-the-demo-data) says.

```cypher
// Synthetic demo data for Neburyx. Every name and number in it is made up.
// Source: banking-demo. Seed: 20261201.
// Run it with cypher-shell against a Neo4j 5 database. It can be run again: it merges nodes by their stable ID and relationships by their stable ID
// (or by their two ends), so a second run adds nothing, and moves every date and time to the day it runs.
// It writes only nodes and relationships of the labels and types below. Use a database you can afford to write to.

// The constraints and indexes the mapping and the app need.
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Account`) REQUIRE n.`accountId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR (n:`Account`) ON (n.`holderName`);
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Customer`) REQUIRE n.`customerId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR (n:`Customer`) ON (n.`fullName`);
CREATE INDEX IF NOT EXISTS FOR (n:`Customer`) ON (n.`authId`);
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Device`) REQUIRE n.`fingerprint` IS UNIQUE;
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`IpAddress`) REQUIRE n.`address` IS UNIQUE;
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Transaction`) REQUIRE n.`transactionId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR (n:`Transaction`) ON (n.`paymentRef`);
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Merchant`) REQUIRE n.`merchantId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR (n:`Merchant`) ON (n.`name`);
CREATE CONSTRAINT IF NOT EXISTS FOR ()-[r:`USES_DEVICE`]-() REQUIRE r.`eventId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR ()-[r:`USES_DEVICE`]-() ON (r.`sourceRecordId`);
CREATE INDEX IF NOT EXISTS FOR ()-[r:`USES_DEVICE`]-() ON (r.`lastSeen`);
CREATE CONSTRAINT IF NOT EXISTS FOR ()-[r:`CONNECTS_FROM`]-() REQUIRE r.`eventId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR ()-[r:`CONNECTS_FROM`]-() ON (r.`sourceRecordId`);
CREATE INDEX IF NOT EXISTS FOR ()-[r:`CONNECTS_FROM`]-() ON (r.`lastSeen`);
CREATE CONSTRAINT IF NOT EXISTS FOR ()-[r:`INITIATED`]-() REQUIRE r.`eventId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR ()-[r:`INITIATED`]-() ON (r.`initiatedAt`);
CREATE INDEX IF NOT EXISTS FOR ()-[r:`TRANSFERRED_TO`]-() ON (r.`transferredAt`);

// The moment the script runs; every date and time below is a distance from it.
:param now => datetime();

// 60 of type account
UNWIND [
{p: {accountId: 'AC-0000000', accountKind: 'checking', holderName: 'Orla Gale', status: 'active'}, d: {openedOn: 1462}},
{p: {accountId: 'AC-0000001', accountKind: 'savings', holderName: 'Bram Orr', status: 'active'}, d: {openedOn: 1467}},
{p: {accountId: 'AC-0000002', accountKind: 'savings', holderName: 'Jun Nash', status: 'dormant'}, d: {openedOn: 637}},
{p: {accountId: 'AC-0000003', accountKind: 'savings', holderName: 'Mara Lowe', status: 'active'}, d: {openedOn: 399}},
{p: {accountId: 'AC-0000004', accountKind: 'checking', holderName: 'Ivo Marsh', status: 'active'}, d: {openedOn: 861}},
{p: {accountId: 'AC-0000005', accountKind: 'business', holderName: 'Leo Orr', status: 'active'}, d: {openedOn: 2827}},
{p: {accountId: 'AC-0000006', accountKind: 'business', holderName: 'Dara Knox', status: 'active'}, d: {openedOn: 350}},
{p: {accountId: 'AC-0000007', accountKind: 'savings', holderName: 'Hana Gale', status: 'dormant'}, d: {openedOn: 2613}},
{p: {accountId: 'AC-0000008', accountKind: 'savings', holderName: 'Ada Park', status: 'dormant'}, d: {openedOn: 2552}},
{p: {accountId: 'AC-0000009', accountKind: 'checking', holderName: 'Kira Hale', status: 'active'}, d: {openedOn: 1936}},
{p: {accountId: 'AC-0000010', accountKind: 'savings', holderName: 'Ivo Park', status: 'active'}, d: {openedOn: 3202}},
{p: {accountId: 'AC-0000011', accountKind: 'checking', holderName: 'Faye Lowe', status: 'active'}, d: {openedOn: 1334}},
{p: {accountId: 'AC-0000012', accountKind: 'business', holderName: 'Jun Ives', status: 'active'}, d: {openedOn: 2172}},
{p: {accountId: 'AC-0000013', accountKind: 'savings', holderName: 'Jun Ives', status: 'dormant'}, d: {openedOn: 3280}},
{p: {accountId: 'AC-0000014', accountKind: 'savings', holderName: 'Ada Birch', status: 'active'}, d: {openedOn: 1614}},
{p: {accountId: 'AC-0000015', accountKind: 'business', holderName: 'Mara Fenn', status: 'active'}, d: {openedOn: 3935}},
{p: {accountId: 'AC-0000016', accountKind: 'savings', holderName: 'Hana Fenn', status: 'active'}, d: {openedOn: 815}},
{p: {accountId: 'AC-0000017', accountKind: 'business', holderName: 'Ada Hale', status: 'active'}, d: {openedOn: 403}},
{p: {accountId: 'AC-0000018', accountKind: 'savings', holderName: 'Ada Cedar', status: 'active'}, d: {openedOn: 957}},
{p: {accountId: 'AC-0000019', accountKind: 'business', holderName: 'Faye Dunn', status: 'active'}, d: {openedOn: 4067}},
{p: {accountId: 'AC-0000020', accountKind: 'savings', holderName: 'Faye Cedar', status: 'dormant'}, d: {openedOn: 3136}},
{p: {accountId: 'AC-0000021', accountKind: 'checking', holderName: 'Dara Gale', status: 'dormant'}, d: {openedOn: 1426}},
{p: {accountId: 'AC-0000022', accountKind: 'business', holderName: 'Cleo Gale', status: 'active'}, d: {openedOn: 2867}},
{p: {accountId: 'AC-0000023', accountKind: 'checking', holderName: 'Ivo Alder', status: 'frozen'}, d: {openedOn: 1816}},
{p: {accountId: 'AC-0000024', accountKind: 'business', holderName: 'Jun Marsh', status: 'active'}, d: {openedOn: 2647}},
{p: {accountId: 'AC-0000025', accountKind: 'checking', holderName: 'Ada Birch', status: 'active'}, d: {openedOn: 198}},
{p: {accountId: 'AC-0000026', accountKind: 'business', holderName: 'Cleo Lowe', status: 'active'}, d: {openedOn: 4237}},
{p: {accountId: 'AC-0000027', accountKind: 'checking', holderName: 'Dara Gale', status: 'dormant'}, d: {openedOn: 1029}},
{p: {accountId: 'AC-0000028', accountKind: 'business', holderName: 'Faye Park', status: 'active'}, d: {openedOn: 3676}},
{p: {accountId: 'AC-0000029', accountKind: 'savings', holderName: 'Bram Cedar', status: 'active'}, d: {openedOn: 123}},
{p: {accountId: 'AC-0000030', accountKind: 'savings', holderName: 'Eli Orr', status: 'frozen'}, d: {openedOn: 411}},
{p: {accountId: 'AC-0000031', accountKind: 'checking', holderName: 'Eli Elm', status: 'dormant'}, d: {openedOn: 2269}},
{p: {accountId: 'AC-0000032', accountKind: 'checking', holderName: 'Cleo Ives', status: 'frozen'}, d: {openedOn: 1411}},
{p: {accountId: 'AC-0000033', accountKind: 'savings', holderName: 'Gus Elm', status: 'active'}, d: {openedOn: 65}},
{p: {accountId: 'AC-0000034', accountKind: 'checking', holderName: 'Cleo Marsh', status: 'active'}, d: {openedOn: 4007}},
{p: {accountId: 'AC-0000035', accountKind: 'business', holderName: 'Ada Lowe', status: 'dormant'}, d: {openedOn: 3052}},
{p: {accountId: 'AC-0000036', accountKind: 'checking', holderName: 'Leo Ives', status: 'active'}, d: {openedOn: 3985}},
{p: {accountId: 'AC-0000037', accountKind: 'savings', holderName: 'Orla Orr', status: 'active'}, d: {openedOn: 3770}},
{p: {accountId: 'AC-0000038', accountKind: 'business', holderName: 'Jun Hale', status: 'dormant'}, d: {openedOn: 3454}},
{p: {accountId: 'AC-0000039', accountKind: 'savings', holderName: 'Mara Hale', status: 'active'}, d: {openedOn: 673}},
{p: {accountId: 'AC-0000040', accountKind: 'savings', holderName: 'Hana Orr', status: 'frozen'}, d: {openedOn: 652}},
{p: {accountId: 'AC-0000041', accountKind: 'business', holderName: 'Nico Knox', status: 'frozen'}, d: {openedOn: 2027}},
{p: {accountId: 'AC-0000042', accountKind: 'savings', holderName: 'Orla Fenn', status: 'active'}, d: {openedOn: 3667}},
{p: {accountId: 'AC-0000043', accountKind: 'savings', holderName: 'Cleo Knox', status: 'active'}, d: {openedOn: 932}},
{p: {accountId: 'AC-0000044', accountKind: 'business', holderName: 'Cleo Fenn', status: 'frozen'}, d: {openedOn: 4069}},
{p: {accountId: 'AC-0000045', accountKind: 'checking', holderName: 'Nico Marsh', status: 'active'}, d: {openedOn: 1577}},
{p: {accountId: 'AC-0000046', accountKind: 'savings', holderName: 'Faye Marsh', status: 'dormant'}, d: {openedOn: 284}},
{p: {accountId: 'AC-0000047', accountKind: 'business', holderName: 'Nico Jett', status: 'active'}, d: {openedOn: 3936}},
{p: {accountId: 'AC-0000048', accountKind: 'checking', holderName: 'Kira Fenn', status: 'active'}, d: {openedOn: 1463}},
{p: {accountId: 'AC-0000049', accountKind: 'business', holderName: 'Mara Jett', status: 'frozen'}, d: {openedOn: 1608}},
{p: {accountId: 'AC-0000050', accountKind: 'business', holderName: 'Nico Cedar', status: 'active'}, d: {openedOn: 3891}},
{p: {accountId: 'AC-0000051', accountKind: 'business', holderName: 'Eli Orr', status: 'active'}, d: {openedOn: 1145}},
{p: {accountId: 'AC-0000052', accountKind: 'business', holderName: 'Cleo Gale', status: 'active'}, d: {openedOn: 2650}},
{p: {accountId: 'AC-0000053', accountKind: 'savings', holderName: 'Eli Alder', status: 'dormant'}, d: {openedOn: 3725}},
{p: {accountId: 'AC-0000054', accountKind: 'business', holderName: 'Jun Orr', status: 'active'}, d: {openedOn: 4120}},
{p: {accountId: 'AC-0000055', accountKind: 'savings', holderName: 'Dara Birch', status: 'active'}, d: {openedOn: 838}},
{p: {accountId: 'AC-0000056', accountKind: 'checking', holderName: 'Eli Park', status: 'active'}, d: {openedOn: 2978}},
{p: {accountId: 'AC-0000057', accountKind: 'savings', holderName: 'Hana Birch', status: 'active'}, d: {openedOn: 1727}},
{p: {accountId: 'AC-0000058', accountKind: 'savings', holderName: 'Cleo Hale', status: 'active'}, d: {openedOn: 1962}},
{p: {accountId: 'AC-0000059', accountKind: 'business', holderName: 'Ada Fenn', status: 'active'}, d: {openedOn: 3896}}
] AS row
MERGE (n:`Account` {accountId: row.p.accountId})
SET n += row.p
SET n.openedOn = CASE WHEN row.d.openedOn IS NULL THEN n.openedOn ELSE date($now) - duration({days: row.d.openedOn}) END
;

// 40 of type customer
UNWIND [
{p: {authId: 'AUTH-0000000', customerId: 'CU-0000000', fullName: 'Ivo Marsh', segment: 'retail'}},
{p: {authId: 'AUTH-0000001', customerId: 'CU-0000001', fullName: 'Kira Orr', segment: 'retail'}},
{p: {authId: 'AUTH-0000002', customerId: 'CU-0000002', fullName: 'Ivo Fenn', segment: 'small-business'}},
{p: {authId: 'AUTH-0000003', customerId: 'CU-0000003', fullName: 'Kira Ives', segment: 'small-business'}},
{p: {authId: 'AUTH-0000004', customerId: 'CU-0000004', fullName: 'Bram Alder', segment: 'small-business'}},
{p: {authId: 'AUTH-0000005', customerId: 'CU-0000005', fullName: 'Kira Knox', segment: 'retail'}},
{p: {authId: 'AUTH-0000006', customerId: 'CU-0000006', fullName: 'Kira Lowe', segment: 'retail'}},
{p: {authId: 'AUTH-0000007', customerId: 'CU-0000007', fullName: 'Faye Gale', segment: 'retail'}},
{p: {authId: 'AUTH-0000008', customerId: 'CU-0000008', fullName: 'Kira Cedar', segment: 'retail'}},
{p: {authId: 'AUTH-0000009', customerId: 'CU-0000009', fullName: 'Nico Nash', segment: 'retail'}},
{p: {authId: 'AUTH-0000010', customerId: 'CU-0000010', fullName: 'Ada Orr', segment: 'retail'}},
{p: {authId: 'AUTH-0000011', customerId: 'CU-0000011', fullName: 'Ada Alder', segment: 'retail'}},
{p: {authId: 'AUTH-0000012', customerId: 'CU-0000012', fullName: 'Jun Ives', segment: 'retail'}},
{p: {authId: 'AUTH-0000013', customerId: 'CU-0000013', fullName: 'Eli Elm', segment: 'retail'}},
{p: {authId: 'AUTH-0000014', customerId: 'CU-0000014', fullName: 'Ada Jett', segment: 'small-business'}},
{p: {authId: 'AUTH-0000015', customerId: 'CU-0000015', fullName: 'Mara Hale', segment: 'small-business'}},
{p: {authId: 'AUTH-0000016', customerId: 'CU-0000016', fullName: 'Dara Jett', segment: 'premier'}},
{p: {authId: 'AUTH-0000017', customerId: 'CU-0000017', fullName: 'Nico Nash', segment: 'small-business'}},
{p: {authId: 'AUTH-0000018', customerId: 'CU-0000018', fullName: 'Faye Marsh', segment: 'retail'}},
{p: {authId: 'AUTH-0000019', customerId: 'CU-0000019', fullName: 'Gus Ives', segment: 'premier'}},
{p: {authId: 'AUTH-0000020', customerId: 'CU-0000020', fullName: 'Gus Jett', segment: 'retail'}},
{p: {authId: 'AUTH-0000021', customerId: 'CU-0000021', fullName: 'Ada Knox', segment: 'retail'}},
{p: {authId: 'AUTH-0000022', customerId: 'CU-0000022', fullName: 'Ada Elm', segment: 'premier'}},
{p: {authId: 'AUTH-0000023', customerId: 'CU-0000023', fullName: 'Mara Gale', segment: 'retail'}},
{p: {authId: 'AUTH-0000024', customerId: 'CU-0000024', fullName: 'Ada Ives', segment: 'retail'}},
{p: {authId: 'AUTH-0000025', customerId: 'CU-0000025', fullName: 'Kira Gale', segment: 'small-business'}},
{p: {authId: 'AUTH-0000026', customerId: 'CU-0000026', fullName: 'Cleo Dunn', segment: 'premier'}},
{p: {authId: 'AUTH-0000027', customerId: 'CU-0000027', fullName: 'Mara Jett', segment: 'small-business'}},
{p: {authId: 'AUTH-0000028', customerId: 'CU-0000028', fullName: 'Hana Jett', segment: 'retail'}},
{p: {authId: 'AUTH-0000029', customerId: 'CU-0000029', fullName: 'Faye Cedar', segment: 'retail'}},
{p: {authId: 'AUTH-0000030', customerId: 'CU-0000030', fullName: 'Orla Fenn', segment: 'premier'}},
{p: {authId: 'AUTH-0000031', customerId: 'CU-0000031', fullName: 'Pia Lowe', segment: 'retail'}},
{p: {authId: 'AUTH-0000032', customerId: 'CU-0000032', fullName: 'Orla Park', segment: 'retail'}},
{p: {authId: 'AUTH-0000033', customerId: 'CU-0000033', fullName: 'Dara Marsh', segment: 'retail'}},
{p: {authId: 'AUTH-0000034', customerId: 'CU-0000034', fullName: 'Pia Fenn', segment: 'retail'}},
{p: {authId: 'AUTH-0000035', customerId: 'CU-0000035', fullName: 'Nico Hale', segment: 'retail'}},
{p: {authId: 'AUTH-0000036', customerId: 'CU-0000036', fullName: 'Hana Lowe', segment: 'retail'}},
{p: {authId: 'AUTH-0000037', customerId: 'CU-0000037', fullName: 'Gus Jett', segment: 'small-business'}},
{p: {authId: 'AUTH-0000038', customerId: 'CU-0000038', fullName: 'Leo Knox', segment: 'premier'}},
{p: {authId: 'AUTH-0000039', customerId: 'CU-0000039', fullName: 'Ivo Alder', segment: 'small-business'}}
] AS row
MERGE (n:`Customer` {customerId: row.p.customerId})
SET n += row.p
;

// 12 of type device
UNWIND [
{p: {fingerprint: 'DV-000000', isShared: true, platform: 'browser'}, s: {firstSeen: 152223649}},
{p: {fingerprint: 'DV-000001', isShared: false, platform: 'windows'}, s: {firstSeen: 138062178}},
{p: {fingerprint: 'DV-000002', isShared: false, platform: 'android'}, s: {firstSeen: 129106632}},
{p: {fingerprint: 'DV-000003', isShared: false, platform: 'browser'}, s: {firstSeen: 193493673}},
{p: {fingerprint: 'DV-000004', isShared: false, platform: 'ios'}, s: {firstSeen: 196697229}},
{p: {fingerprint: 'DV-000005', isShared: false, platform: 'android'}, s: {firstSeen: 157746044}},
{p: {fingerprint: 'DV-000006', isShared: false, platform: 'windows'}, s: {firstSeen: 50065650}},
{p: {fingerprint: 'DV-000007', isShared: false, platform: 'linux'}, s: {firstSeen: 31536412}},
{p: {fingerprint: 'DV-000008', isShared: false, platform: 'ios'}, s: {firstSeen: 176571790}},
{p: {fingerprint: 'DV-000009', isShared: false, platform: 'ios'}, s: {firstSeen: 89751917}},
{p: {fingerprint: 'DV-000010', isShared: false, platform: 'windows'}, s: {firstSeen: 173510150}},
{p: {fingerprint: 'DV-000011', isShared: false, platform: 'android'}, s: {firstSeen: 121743381}}
] AS row
MERGE (n:`Device` {fingerprint: row.p.fingerprint})
SET n += row.p
SET n.firstSeen = CASE WHEN row.s.firstSeen IS NULL THEN n.firstSeen ELSE $now - duration({seconds: row.s.firstSeen}) END
;

// 12 of type ip_address
UNWIND [
{p: {address: 'ip-00000', isShared: true, network: 'residential'}},
{p: {address: 'ip-00001', isShared: false, network: 'mobile'}},
{p: {address: 'ip-00002', isShared: false, network: 'residential'}},
{p: {address: 'ip-00003', isShared: false, network: 'residential'}},
{p: {address: 'ip-00004', isShared: false, network: 'mobile'}},
{p: {address: 'ip-00005', isShared: false, network: 'residential'}},
{p: {address: 'ip-00006', isShared: false, network: 'residential'}},
{p: {address: 'ip-00007', isShared: false, network: 'residential'}},
{p: {address: 'ip-00008', isShared: false, network: 'mobile'}},
{p: {address: 'ip-00009', isShared: false, network: 'corporate'}},
{p: {address: 'ip-00010', isShared: false, network: 'residential'}},
{p: {address: 'ip-00011', isShared: false, network: 'residential'}}
] AS row
MERGE (n:`IpAddress` {address: row.p.address})
SET n += row.p
;

// 60 of type transaction
UNWIND [
{p: {amount: 1900.4, channel: 'transfer', status: 'settled', transactionId: 'TX-0000000'}},
{p: {amount: 541.52, channel: 'wallet', status: 'pending', transactionId: 'TX-0000001'}},
{p: {amount: 2025.99, channel: 'wallet', status: 'pending', transactionId: 'TX-0000002'}},
{p: {amount: 3169.46, channel: 'transfer', status: 'pending', transactionId: 'TX-0000003'}},
{p: {amount: 2965.59, channel: 'transfer', status: 'settled', transactionId: 'TX-0000004'}},
{p: {amount: 3228.59, channel: 'card', status: 'reversed', transactionId: 'TX-0000005'}},
{p: {amount: 3079.55, channel: 'transfer', status: 'settled', transactionId: 'TX-0000006'}},
{p: {amount: 1364.72, channel: 'card', status: 'settled', transactionId: 'TX-0000007'}},
{p: {amount: 3055.08, channel: 'wallet', status: 'settled', transactionId: 'TX-0000008'}},
{p: {amount: 1409.08, channel: 'card', status: 'settled', transactionId: 'TX-0000009'}},
{p: {amount: 4316.47, channel: 'card', status: 'settled', transactionId: 'TX-0000010'}},
{p: {amount: 966.88, channel: 'wallet', status: 'settled', transactionId: 'TX-0000011'}},
{p: {amount: 2466.37, channel: 'transfer', status: 'settled', transactionId: 'TX-0000012'}},
{p: {amount: 1254.43, channel: 'wallet', status: 'settled', transactionId: 'TX-0000013'}},
{p: {amount: 4343.63, channel: 'card', status: 'pending', transactionId: 'TX-0000014'}},
{p: {amount: 1708.85, channel: 'wallet', status: 'settled', transactionId: 'TX-0000015'}},
{p: {amount: 3418.88, channel: 'card', status: 'settled', transactionId: 'TX-0000016'}},
{p: {amount: 3833.26, channel: 'wallet', status: 'settled', transactionId: 'TX-0000017'}},
{p: {amount: 4627.0, channel: 'card', status: 'pending', transactionId: 'TX-0000018'}},
{p: {amount: 2566.76, channel: 'wallet', status: 'settled', transactionId: 'TX-0000019'}},
{p: {amount: 4522.77, channel: 'wallet', status: 'pending', transactionId: 'TX-0000020'}},
{p: {amount: 3053.38, channel: 'wallet', status: 'settled', transactionId: 'TX-0000021'}},
{p: {amount: 2609.31, channel: 'transfer', status: 'settled', transactionId: 'TX-0000022'}},
{p: {amount: 1660.0, channel: 'transfer', status: 'settled', transactionId: 'TX-0000023'}},
{p: {amount: 1460.06, channel: 'transfer', status: 'settled', transactionId: 'TX-0000024'}},
{p: {amount: 167.46, channel: 'transfer', status: 'pending', transactionId: 'TX-0000025'}},
{p: {amount: 1672.57, channel: 'wallet', status: 'settled', transactionId: 'TX-0000026'}},
{p: {amount: 2261.79, channel: 'transfer', status: 'settled', transactionId: 'TX-0000027'}},
{p: {amount: 2719.64, channel: 'wallet', status: 'settled', transactionId: 'TX-0000028'}},
{p: {amount: 4356.55, channel: 'wallet', status: 'settled', transactionId: 'TX-0000029'}},
{p: {amount: 1907.12, channel: 'wallet', status: 'settled', transactionId: 'TX-0000030'}},
{p: {amount: 4063.97, channel: 'wallet', status: 'settled', transactionId: 'TX-0000031'}},
{p: {amount: 4843.71, channel: 'card', status: 'settled', transactionId: 'TX-0000032'}},
{p: {amount: 793.7, channel: 'wallet', status: 'pending', transactionId: 'TX-0000033'}},
{p: {amount: 4302.12, channel: 'card', status: 'reversed', transactionId: 'TX-0000034'}},
{p: {amount: 3221.9, channel: 'card', status: 'settled', transactionId: 'TX-0000035'}},
{p: {amount: 3698.2, channel: 'card', status: 'settled', transactionId: 'TX-0000036'}},
{p: {amount: 2230.17, channel: 'card', status: 'reversed', transactionId: 'TX-0000037'}},
{p: {amount: 3091.09, channel: 'transfer', status: 'settled', transactionId: 'TX-0000038'}},
{p: {amount: 3503.64, channel: 'card', status: 'settled', transactionId: 'TX-0000039'}},
{p: {amount: 4004.93, channel: 'card', status: 'settled', transactionId: 'TX-0000040'}},
{p: {amount: 4850.38, channel: 'transfer', status: 'pending', transactionId: 'TX-0000041'}},
{p: {amount: 4190.07, channel: 'card', status: 'pending', transactionId: 'TX-0000042'}},
{p: {amount: 4270.6, channel: 'card', status: 'settled', transactionId: 'TX-0000043'}},
{p: {amount: 2005.88, channel: 'card', status: 'settled', transactionId: 'TX-0000044'}},
{p: {amount: 2975.68, channel: 'transfer', status: 'settled', transactionId: 'TX-0000045'}},
{p: {amount: 267.17, channel: 'wallet', status: 'settled', transactionId: 'TX-0000046'}},
{p: {amount: 578.3, channel: 'wallet', status: 'settled', transactionId: 'TX-0000047'}},
{p: {amount: 4306.98, channel: 'transfer', status: 'settled', transactionId: 'TX-0000048'}},
{p: {amount: 4095.72, channel: 'card', status: 'settled', transactionId: 'TX-0000049'}},
{p: {amount: 3837.41, channel: 'transfer', status: 'settled', transactionId: 'TX-0000050'}},
{p: {amount: 456.51, channel: 'card', status: 'settled', transactionId: 'TX-0000051'}},
{p: {amount: 2384.64, channel: 'wallet', status: 'reversed', transactionId: 'TX-0000052'}},
{p: {amount: 4536.64, channel: 'card', status: 'settled', transactionId: 'TX-0000053'}},
{p: {amount: 456.97, channel: 'card', status: 'settled', transactionId: 'TX-0000054'}},
{p: {amount: 1439.91, channel: 'transfer', status: 'settled', transactionId: 'TX-0000055'}},
{p: {amount: 3077.76, channel: 'card', status: 'settled', transactionId: 'TX-0000056'}},
{p: {amount: 1455.99, channel: 'card', status: 'settled', transactionId: 'TX-0000057'}},
{p: {amount: 2257.31, channel: 'transfer', status: 'settled', transactionId: 'TX-0000058'}},
{p: {amount: 1203.88, channel: 'wallet', status: 'pending', transactionId: 'TX-0000059'}}
] AS row
MERGE (n:`Transaction` {transactionId: row.p.transactionId})
SET n += row.p
;

// 8 of type merchant
UNWIND [
{p: {category: 'grocery', merchantId: 'MR-0000', name: 'Merchant 0000'}},
{p: {category: 'travel', merchantId: 'MR-0001', name: 'Merchant 0001'}},
{p: {category: 'travel', merchantId: 'MR-0002', name: 'Merchant 0002'}},
{p: {category: 'travel', merchantId: 'MR-0003', name: 'Merchant 0003'}},
{p: {category: 'grocery', merchantId: 'MR-0004', name: 'Merchant 0004'}},
{p: {category: 'dining', merchantId: 'MR-0005', name: 'Merchant 0005'}},
{p: {category: 'services', merchantId: 'MR-0006', name: 'Merchant 0006'}},
{p: {category: 'services', merchantId: 'MR-0007', name: 'Merchant 0007'}}
] AS row
MERGE (n:`Merchant` {merchantId: row.p.merchantId})
SET n += row.p
;

// 62 of type HOLDS_ACCOUNT
UNWIND [
{f: 'CU-0000000', t: 'AC-0000017', p: {}},
{f: 'CU-0000000', t: 'AC-0000035', p: {}},
{f: 'CU-0000001', t: 'AC-0000018', p: {}},
{f: 'CU-0000001', t: 'AC-0000058', p: {}},
{f: 'CU-0000002', t: 'AC-0000038', p: {}},
{f: 'CU-0000002', t: 'AC-0000044', p: {}},
{f: 'CU-0000003', t: 'AC-0000018', p: {}},
{f: 'CU-0000003', t: 'AC-0000019', p: {}},
{f: 'CU-0000004', t: 'AC-0000041', p: {}},
{f: 'CU-0000004', t: 'AC-0000046', p: {}},
{f: 'CU-0000005', t: 'AC-0000024', p: {}},
{f: 'CU-0000005', t: 'AC-0000047', p: {}},
{f: 'CU-0000006', t: 'AC-0000049', p: {}},
{f: 'CU-0000006', t: 'AC-0000059', p: {}},
{f: 'CU-0000007', t: 'AC-0000003', p: {}},
{f: 'CU-0000007', t: 'AC-0000028', p: {}},
{f: 'CU-0000008', t: 'AC-0000019', p: {}},
{f: 'CU-0000008', t: 'AC-0000053', p: {}},
{f: 'CU-0000009', t: 'AC-0000049', p: {}},
{f: 'CU-0000010', t: 'AC-0000004', p: {}},
{f: 'CU-0000010', t: 'AC-0000034', p: {}},
{f: 'CU-0000011', t: 'AC-0000048', p: {}},
{f: 'CU-0000012', t: 'AC-0000007', p: {}},
{f: 'CU-0000012', t: 'AC-0000045', p: {}},
{f: 'CU-0000013', t: 'AC-0000040', p: {}},
{f: 'CU-0000014', t: 'AC-0000019', p: {}},
{f: 'CU-0000015', t: 'AC-0000010', p: {}},
{f: 'CU-0000016', t: 'AC-0000001', p: {}},
{f: 'CU-0000017', t: 'AC-0000021', p: {}},
{f: 'CU-0000017', t: 'AC-0000038', p: {}},
{f: 'CU-0000018', t: 'AC-0000001', p: {}},
{f: 'CU-0000019', t: 'AC-0000035', p: {}},
{f: 'CU-0000019', t: 'AC-0000053', p: {}},
{f: 'CU-0000020', t: 'AC-0000005', p: {}},
{f: 'CU-0000020', t: 'AC-0000017', p: {}},
{f: 'CU-0000021', t: 'AC-0000048', p: {}},
{f: 'CU-0000021', t: 'AC-0000053', p: {}},
{f: 'CU-0000022', t: 'AC-0000039', p: {}},
{f: 'CU-0000023', t: 'AC-0000035', p: {}},
{f: 'CU-0000023', t: 'AC-0000055', p: {}},
{f: 'CU-0000024', t: 'AC-0000040', p: {}},
{f: 'CU-0000025', t: 'AC-0000041', p: {}},
{f: 'CU-0000025', t: 'AC-0000046', p: {}},
{f: 'CU-0000026', t: 'AC-0000035', p: {}},
{f: 'CU-0000026', t: 'AC-0000036', p: {}},
{f: 'CU-0000027', t: 'AC-0000037', p: {}},
{f: 'CU-0000027', t: 'AC-0000052', p: {}},
{f: 'CU-0000028', t: 'AC-0000002', p: {}},
{f: 'CU-0000029', t: 'AC-0000032', p: {}},
{f: 'CU-0000030', t: 'AC-0000019', p: {}},
{f: 'CU-0000031', t: 'AC-0000025', p: {}},
{f: 'CU-0000031', t: 'AC-0000043', p: {}},
{f: 'CU-0000032', t: 'AC-0000000', p: {}},
{f: 'CU-0000033', t: 'AC-0000010', p: {}},
{f: 'CU-0000033', t: 'AC-0000054', p: {}},
{f: 'CU-0000034', t: 'AC-0000056', p: {}},
{f: 'CU-0000035', t: 'AC-0000025', p: {}},
{f: 'CU-0000035', t: 'AC-0000028', p: {}},
{f: 'CU-0000036', t: 'AC-0000005', p: {}},
{f: 'CU-0000037', t: 'AC-0000019', p: {}},
{f: 'CU-0000038', t: 'AC-0000029', p: {}},
{f: 'CU-0000039', t: 'AC-0000000', p: {}}
] AS row
MATCH (a:`Customer` {customerId: row.f})
MATCH (b:`Account` {accountId: row.t})
MERGE (a)-[r:`HOLDS_ACCOUNT`]->(b)
SET r += row.p
;

// 66 of type USES_DEVICE
UNWIND [
{f: 'AC-0000000', t: 'DV-000000', p: {eventId: 'UD-0000000', sourceRecordId: 'SRC-UD-0000000'}, s: {lastSeen: 381969}},
{f: 'AC-0000001', t: 'DV-000000', p: {eventId: 'UD-0000001', sourceRecordId: 'SRC-UD-0000001'}, s: {lastSeen: 326876}},
{f: 'AC-0000002', t: 'DV-000000', p: {eventId: 'UD-0000002', sourceRecordId: 'SRC-UD-0000002'}, s: {lastSeen: 382297}},
{f: 'AC-0000003', t: 'DV-000000', p: {eventId: 'UD-0000003', sourceRecordId: 'SRC-UD-0000003'}, s: {lastSeen: 367905}},
{f: 'AC-0000004', t: 'DV-000000', p: {eventId: 'UD-0000004', sourceRecordId: 'SRC-UD-0000004'}, s: {lastSeen: 337416}},
{f: 'AC-0000005', t: 'DV-000000', p: {eventId: 'UD-0000005', sourceRecordId: 'SRC-UD-0000005'}, s: {lastSeen: 406254}},
{f: 'AC-0000006', t: 'DV-000000', p: {eventId: 'UD-0000006', sourceRecordId: 'SRC-UD-0000006'}, s: {lastSeen: 106522}},
{f: 'AC-0000007', t: 'DV-000000', p: {eventId: 'UD-0000007', sourceRecordId: 'SRC-UD-0000007'}, s: {lastSeen: 344435}},
{f: 'AC-0000008', t: 'DV-000000', p: {eventId: 'UD-0000008', sourceRecordId: 'SRC-UD-0000008'}, s: {lastSeen: 376385}},
{f: 'AC-0000009', t: 'DV-000000', p: {eventId: 'UD-0000009', sourceRecordId: 'SRC-UD-0000009'}, s: {lastSeen: 244691}},
{f: 'AC-0000010', t: 'DV-000000', p: {eventId: 'UD-0000010', sourceRecordId: 'SRC-UD-0000010'}, s: {lastSeen: 115436}},
{f: 'AC-0000011', t: 'DV-000000', p: {eventId: 'UD-0000011', sourceRecordId: 'SRC-UD-0000011'}, s: {lastSeen: 340477}},
{f: 'AC-0000012', t: 'DV-000000', p: {eventId: 'UD-0000012', sourceRecordId: 'SRC-UD-0000012'}, s: {lastSeen: 143242}},
{f: 'AC-0000013', t: 'DV-000000', p: {eventId: 'UD-0000013', sourceRecordId: 'SRC-UD-0000013'}, s: {lastSeen: 350586}},
{f: 'AC-0000014', t: 'DV-000000', p: {eventId: 'UD-0000014', sourceRecordId: 'SRC-UD-0000014'}, s: {lastSeen: 417151}},
{f: 'AC-0000015', t: 'DV-000000', p: {eventId: 'UD-0000015', sourceRecordId: 'SRC-UD-0000015'}, s: {lastSeen: 295056}},
{f: 'AC-0000016', t: 'DV-000000', p: {eventId: 'UD-0000016', sourceRecordId: 'SRC-UD-0000016'}, s: {lastSeen: 179123}},
{f: 'AC-0000017', t: 'DV-000000', p: {eventId: 'UD-0000017', sourceRecordId: 'SRC-UD-0000017'}, s: {lastSeen: 366217}},
{f: 'AC-0000018', t: 'DV-000000', p: {eventId: 'UD-0000018', sourceRecordId: 'SRC-UD-0000018'}, s: {lastSeen: 252488}},
{f: 'AC-0000019', t: 'DV-000000', p: {eventId: 'UD-0000019', sourceRecordId: 'SRC-UD-0000019'}, s: {lastSeen: 148263}},
{f: 'AC-0000020', t: 'DV-000000', p: {eventId: 'UD-0000020', sourceRecordId: 'SRC-UD-0000020'}, s: {lastSeen: 378581}},
{f: 'AC-0000021', t: 'DV-000000', p: {eventId: 'UD-0000021', sourceRecordId: 'SRC-UD-0000021'}, s: {lastSeen: 174684}},
{f: 'AC-0000022', t: 'DV-000000', p: {eventId: 'UD-0000022', sourceRecordId: 'SRC-UD-0000022'}, s: {lastSeen: 288543}},
{f: 'AC-0000023', t: 'DV-000000', p: {eventId: 'UD-0000023', sourceRecordId: 'SRC-UD-0000023'}, s: {lastSeen: 283583}},
{f: 'AC-0000024', t: 'DV-000000', p: {eventId: 'UD-0000024', sourceRecordId: 'SRC-UD-0000024'}, s: {lastSeen: 323051}},
{f: 'AC-0000025', t: 'DV-000000', p: {eventId: 'UD-0000025', sourceRecordId: 'SRC-UD-0000025'}, s: {lastSeen: 212120}},
{f: 'AC-0000026', t: 'DV-000000', p: {eventId: 'UD-0000026', sourceRecordId: 'SRC-UD-0000026'}, s: {lastSeen: 359126}},
{f: 'AC-0000027', t: 'DV-000000', p: {eventId: 'UD-0000027', sourceRecordId: 'SRC-UD-0000027'}, s: {lastSeen: 330877}},
{f: 'AC-0000028', t: 'DV-000000', p: {eventId: 'UD-0000028', sourceRecordId: 'SRC-UD-0000028'}, s: {lastSeen: 249895}},
{f: 'AC-0000029', t: 'DV-000000', p: {eventId: 'UD-0000029', sourceRecordId: 'SRC-UD-0000029'}, s: {lastSeen: 299403}},
{f: 'AC-0000030', t: 'DV-000000', p: {eventId: 'UD-0000030', sourceRecordId: 'SRC-UD-0000030'}, s: {lastSeen: 326247}},
{f: 'AC-0000031', t: 'DV-000000', p: {eventId: 'UD-0000031', sourceRecordId: 'SRC-UD-0000031'}, s: {lastSeen: 292849}},
{f: 'AC-0000032', t: 'DV-000000', p: {eventId: 'UD-0000032', sourceRecordId: 'SRC-UD-0000032'}, s: {lastSeen: 281598}},
{f: 'AC-0000033', t: 'DV-000000', p: {eventId: 'UD-0000033', sourceRecordId: 'SRC-UD-0000033'}, s: {lastSeen: 403306}},
{f: 'AC-0000034', t: 'DV-000000', p: {eventId: 'UD-0000034', sourceRecordId: 'SRC-UD-0000034'}, s: {lastSeen: 267043}},
{f: 'AC-0000035', t: 'DV-000000', p: {eventId: 'UD-0000035', sourceRecordId: 'SRC-UD-0000035'}, s: {lastSeen: 239608}},
{f: 'AC-0000036', t: 'DV-000000', p: {eventId: 'UD-0000036', sourceRecordId: 'SRC-UD-0000036'}, s: {lastSeen: 371138}},
{f: 'AC-0000037', t: 'DV-000000', p: {eventId: 'UD-0000037', sourceRecordId: 'SRC-UD-0000037'}, s: {lastSeen: 96825}},
{f: 'AC-0000038', t: 'DV-000000', p: {eventId: 'UD-0000038', sourceRecordId: 'SRC-UD-0000038'}, s: {lastSeen: 213709}},
{f: 'AC-0000039', t: 'DV-000000', p: {eventId: 'UD-0000039', sourceRecordId: 'SRC-UD-0000039'}, s: {lastSeen: 363195}},
{f: 'AC-0000040', t: 'DV-000007', p: {eventId: 'UD-0000040', sourceRecordId: 'SRC-UD-0000040'}, s: {lastSeen: 147262}},
{f: 'AC-0000041', t: 'DV-000003', p: {eventId: 'UD-0000041', sourceRecordId: 'SRC-UD-0000041'}, s: {lastSeen: 869710}},
{f: 'AC-0000042', t: 'DV-000008', p: {eventId: 'UD-0000042', sourceRecordId: 'SRC-UD-0000042'}},
{f: 'AC-0000043', t: 'DV-000005', p: {eventId: 'UD-0000043', sourceRecordId: 'SRC-UD-0000043'}, s: {lastSeen: 318778}},
{f: 'AC-0000044', t: 'DV-000003', p: {eventId: 'UD-0000044', sourceRecordId: 'SRC-UD-0000044'}, s: {lastSeen: 516203}},
{f: 'AC-0000045', t: 'DV-000009', p: {eventId: 'UD-0000045', sourceRecordId: 'SRC-UD-0000045'}, s: {lastSeen: 356910}},
{f: 'AC-0000046', t: 'DV-000004', p: {eventId: 'UD-0000046', sourceRecordId: 'SRC-UD-0000046'}, s: {lastSeen: 769674}},
{f: 'AC-0000047', t: 'DV-000004', p: {eventId: 'UD-0000047', sourceRecordId: 'SRC-UD-0000047'}, s: {lastSeen: 1194255}},
{f: 'AC-0000048', t: 'DV-000005', p: {eventId: 'UD-0000048', sourceRecordId: 'SRC-UD-0000048'}, s: {lastSeen: 1646093}},
{f: 'AC-0000049', t: 'DV-000008', p: {eventId: 'UD-0000049', sourceRecordId: 'SRC-UD-0000049'}},
{f: 'AC-0000050', t: 'DV-000003', p: {eventId: 'UD-0000050', sourceRecordId: 'SRC-UD-0000050'}, s: {lastSeen: 430717}},
{f: 'AC-0000051', t: 'DV-000002', p: {eventId: 'UD-0000051', sourceRecordId: 'SRC-UD-0000051'}, s: {lastSeen: 2491382}},
{f: 'AC-0000052', t: 'DV-000007', p: {eventId: 'UD-0000052', sourceRecordId: 'SRC-UD-0000052'}, s: {lastSeen: 481872}},
{f: 'AC-0000053', t: 'DV-000009', p: {eventId: 'UD-0000053', sourceRecordId: 'SRC-UD-0000053'}, s: {lastSeen: 957001}},
{f: 'AC-0000054', t: 'DV-000005', p: {eventId: 'UD-0000054', sourceRecordId: 'SRC-UD-0000054'}, s: {lastSeen: 1297846}},
{f: 'AC-0000055', t: 'DV-000009', p: {eventId: 'UD-0000055', sourceRecordId: 'SRC-UD-0000055'}, s: {lastSeen: 1818417}},
{f: 'AC-0000056', t: 'DV-000002', p: {eventId: 'UD-0000056', sourceRecordId: 'SRC-UD-0000056'}, s: {lastSeen: 1864065}},
{f: 'AC-0000057', t: 'DV-000002', p: {eventId: 'UD-0000057', sourceRecordId: 'SRC-UD-0000057'}, s: {lastSeen: 418533}},
{f: 'AC-0000058', t: 'DV-000006', p: {eventId: 'UD-0000058', sourceRecordId: 'SRC-UD-0000058'}, s: {lastSeen: 2075788}},
{f: 'AC-0000059', t: 'DV-000006', p: {eventId: 'UD-0000059', sourceRecordId: 'SRC-UD-0000059'}, s: {lastSeen: 106476}},
{f: 'AC-0000050', t: 'DV-000010', p: {eventId: 'UD-0000060', sourceRecordId: 'SRC-UD-0000060'}, s: {lastSeen: 272400}},
{f: 'AC-0000051', t: 'DV-000010', p: {eventId: 'UD-0000061', sourceRecordId: 'SRC-UD-0000061'}, s: {lastSeen: 193773}},
{f: 'AC-0000052', t: 'DV-000010', p: {eventId: 'UD-0000062', sourceRecordId: 'SRC-UD-0000062'}, s: {lastSeen: 137832}},
{f: 'AC-0000053', t: 'DV-000010', p: {eventId: 'UD-0000063', sourceRecordId: 'SRC-UD-0000063'}, s: {lastSeen: 240415}},
{f: 'AC-0000054', t: 'DV-000010', p: {eventId: 'UD-0000064', sourceRecordId: 'SRC-UD-0000064'}, s: {lastSeen: 333752}},
{f: 'AC-0000055', t: 'DV-000010', p: {eventId: 'UD-0000065', sourceRecordId: 'SRC-UD-0000065'}, s: {lastSeen: 215912}}
] AS row
MATCH (a:`Account` {accountId: row.f})
MATCH (b:`Device` {fingerprint: row.t})
MERGE (a)-[r:`USES_DEVICE` {eventId: row.p.eventId}]->(b)
SET r += row.p
SET r.lastSeen = CASE WHEN row.s.lastSeen IS NULL THEN r.lastSeen ELSE $now - duration({seconds: row.s.lastSeen}) END
;

// 66 of type CONNECTS_FROM
UNWIND [
{f: 'AC-0000000', t: 'ip-00000', p: {eventId: 'CF-0000000', sourceRecordId: 'SRC-CF-0000000'}, s: {lastSeen: 195431}},
{f: 'AC-0000001', t: 'ip-00000', p: {eventId: 'CF-0000001', sourceRecordId: 'SRC-CF-0000001'}, s: {lastSeen: 97360}},
{f: 'AC-0000002', t: 'ip-00000', p: {eventId: 'CF-0000002', sourceRecordId: 'SRC-CF-0000002'}, s: {lastSeen: 163691}},
{f: 'AC-0000003', t: 'ip-00000', p: {eventId: 'CF-0000003', sourceRecordId: 'SRC-CF-0000003'}, s: {lastSeen: 216785}},
{f: 'AC-0000004', t: 'ip-00000', p: {eventId: 'CF-0000004', sourceRecordId: 'SRC-CF-0000004'}, s: {lastSeen: 156383}},
{f: 'AC-0000005', t: 'ip-00000', p: {eventId: 'CF-0000005', sourceRecordId: 'SRC-CF-0000005'}, s: {lastSeen: 343293}},
{f: 'AC-0000006', t: 'ip-00000', p: {eventId: 'CF-0000006', sourceRecordId: 'SRC-CF-0000006'}, s: {lastSeen: 358173}},
{f: 'AC-0000007', t: 'ip-00000', p: {eventId: 'CF-0000007', sourceRecordId: 'SRC-CF-0000007'}, s: {lastSeen: 124596}},
{f: 'AC-0000008', t: 'ip-00000', p: {eventId: 'CF-0000008', sourceRecordId: 'SRC-CF-0000008'}, s: {lastSeen: 103316}},
{f: 'AC-0000009', t: 'ip-00000', p: {eventId: 'CF-0000009', sourceRecordId: 'SRC-CF-0000009'}, s: {lastSeen: 119337}},
{f: 'AC-0000010', t: 'ip-00000', p: {eventId: 'CF-0000010', sourceRecordId: 'SRC-CF-0000010'}, s: {lastSeen: 149315}},
{f: 'AC-0000011', t: 'ip-00000', p: {eventId: 'CF-0000011', sourceRecordId: 'SRC-CF-0000011'}, s: {lastSeen: 142306}},
{f: 'AC-0000012', t: 'ip-00000', p: {eventId: 'CF-0000012', sourceRecordId: 'SRC-CF-0000012'}, s: {lastSeen: 365227}},
{f: 'AC-0000013', t: 'ip-00000', p: {eventId: 'CF-0000013', sourceRecordId: 'SRC-CF-0000013'}, s: {lastSeen: 221668}},
{f: 'AC-0000014', t: 'ip-00000', p: {eventId: 'CF-0000014', sourceRecordId: 'SRC-CF-0000014'}, s: {lastSeen: 376320}},
{f: 'AC-0000015', t: 'ip-00000', p: {eventId: 'CF-0000015', sourceRecordId: 'SRC-CF-0000015'}, s: {lastSeen: 123948}},
{f: 'AC-0000016', t: 'ip-00000', p: {eventId: 'CF-0000016', sourceRecordId: 'SRC-CF-0000016'}, s: {lastSeen: 239943}},
{f: 'AC-0000017', t: 'ip-00000', p: {eventId: 'CF-0000017', sourceRecordId: 'SRC-CF-0000017'}, s: {lastSeen: 261128}},
{f: 'AC-0000018', t: 'ip-00000', p: {eventId: 'CF-0000018', sourceRecordId: 'SRC-CF-0000018'}, s: {lastSeen: 411549}},
{f: 'AC-0000019', t: 'ip-00000', p: {eventId: 'CF-0000019', sourceRecordId: 'SRC-CF-0000019'}, s: {lastSeen: 314592}},
{f: 'AC-0000020', t: 'ip-00000', p: {eventId: 'CF-0000020', sourceRecordId: 'SRC-CF-0000020'}, s: {lastSeen: 384117}},
{f: 'AC-0000021', t: 'ip-00000', p: {eventId: 'CF-0000021', sourceRecordId: 'SRC-CF-0000021'}, s: {lastSeen: 420483}},
{f: 'AC-0000022', t: 'ip-00000', p: {eventId: 'CF-0000022', sourceRecordId: 'SRC-CF-0000022'}, s: {lastSeen: 415673}},
{f: 'AC-0000023', t: 'ip-00000', p: {eventId: 'CF-0000023', sourceRecordId: 'SRC-CF-0000023'}, s: {lastSeen: 426086}},
{f: 'AC-0000024', t: 'ip-00000', p: {eventId: 'CF-0000024', sourceRecordId: 'SRC-CF-0000024'}, s: {lastSeen: 99377}},
{f: 'AC-0000025', t: 'ip-00000', p: {eventId: 'CF-0000025', sourceRecordId: 'SRC-CF-0000025'}, s: {lastSeen: 98322}},
{f: 'AC-0000026', t: 'ip-00000', p: {eventId: 'CF-0000026', sourceRecordId: 'SRC-CF-0000026'}, s: {lastSeen: 187429}},
{f: 'AC-0000027', t: 'ip-00000', p: {eventId: 'CF-0000027', sourceRecordId: 'SRC-CF-0000027'}, s: {lastSeen: 353669}},
{f: 'AC-0000028', t: 'ip-00000', p: {eventId: 'CF-0000028', sourceRecordId: 'SRC-CF-0000028'}, s: {lastSeen: 386227}},
{f: 'AC-0000029', t: 'ip-00000', p: {eventId: 'CF-0000029', sourceRecordId: 'SRC-CF-0000029'}, s: {lastSeen: 372921}},
{f: 'AC-0000030', t: 'ip-00000', p: {eventId: 'CF-0000030', sourceRecordId: 'SRC-CF-0000030'}, s: {lastSeen: 168186}},
{f: 'AC-0000031', t: 'ip-00000', p: {eventId: 'CF-0000031', sourceRecordId: 'SRC-CF-0000031'}, s: {lastSeen: 424734}},
{f: 'AC-0000032', t: 'ip-00000', p: {eventId: 'CF-0000032', sourceRecordId: 'SRC-CF-0000032'}, s: {lastSeen: 386049}},
{f: 'AC-0000033', t: 'ip-00000', p: {eventId: 'CF-0000033', sourceRecordId: 'SRC-CF-0000033'}, s: {lastSeen: 228220}},
{f: 'AC-0000034', t: 'ip-00000', p: {eventId: 'CF-0000034', sourceRecordId: 'SRC-CF-0000034'}, s: {lastSeen: 176888}},
{f: 'AC-0000035', t: 'ip-00000', p: {eventId: 'CF-0000035', sourceRecordId: 'SRC-CF-0000035'}, s: {lastSeen: 140928}},
{f: 'AC-0000036', t: 'ip-00000', p: {eventId: 'CF-0000036', sourceRecordId: 'SRC-CF-0000036'}, s: {lastSeen: 327765}},
{f: 'AC-0000037', t: 'ip-00000', p: {eventId: 'CF-0000037', sourceRecordId: 'SRC-CF-0000037'}, s: {lastSeen: 99318}},
{f: 'AC-0000038', t: 'ip-00000', p: {eventId: 'CF-0000038', sourceRecordId: 'SRC-CF-0000038'}, s: {lastSeen: 346404}},
{f: 'AC-0000039', t: 'ip-00000', p: {eventId: 'CF-0000039', sourceRecordId: 'SRC-CF-0000039'}, s: {lastSeen: 380414}},
{f: 'AC-0000040', t: 'ip-00006', p: {eventId: 'CF-0000040', sourceRecordId: 'SRC-CF-0000040'}, s: {lastSeen: 100425}},
{f: 'AC-0000041', t: 'ip-00006', p: {eventId: 'CF-0000041', sourceRecordId: 'SRC-CF-0000041'}, s: {lastSeen: 231641}},
{f: 'AC-0000042', t: 'ip-00004', p: {eventId: 'CF-0000042', sourceRecordId: 'SRC-CF-0000042'}, s: {lastSeen: 2537141}},
{f: 'AC-0000043', t: 'ip-00008', p: {eventId: 'CF-0000043', sourceRecordId: 'SRC-CF-0000043'}},
{f: 'AC-0000044', t: 'ip-00008', p: {eventId: 'CF-0000044', sourceRecordId: 'SRC-CF-0000044'}, s: {lastSeen: 2249889}},
{f: 'AC-0000045', t: 'ip-00007', p: {eventId: 'CF-0000045', sourceRecordId: 'SRC-CF-0000045'}, s: {lastSeen: 816888}},
{f: 'AC-0000046', t: 'ip-00002', p: {eventId: 'CF-0000046', sourceRecordId: 'SRC-CF-0000046'}, s: {lastSeen: 2109483}},
{f: 'AC-0000047', t: 'ip-00005', p: {eventId: 'CF-0000047', sourceRecordId: 'SRC-CF-0000047'}, s: {lastSeen: 141091}},
{f: 'AC-0000048', t: 'ip-00008', p: {eventId: 'CF-0000048', sourceRecordId: 'SRC-CF-0000048'}, s: {lastSeen: 1555318}},
{f: 'AC-0000049', t: 'ip-00003', p: {eventId: 'CF-0000049', sourceRecordId: 'SRC-CF-0000049'}, s: {lastSeen: 2316802}},
{f: 'AC-0000050', t: 'ip-00004', p: {eventId: 'CF-0000050', sourceRecordId: 'SRC-CF-0000050'}, s: {lastSeen: 2514381}},
{f: 'AC-0000051', t: 'ip-00008', p: {eventId: 'CF-0000051', sourceRecordId: 'SRC-CF-0000051'}, s: {lastSeen: 2506329}},
{f: 'AC-0000052', t: 'ip-00008', p: {eventId: 'CF-0000052', sourceRecordId: 'SRC-CF-0000052'}, s: {lastSeen: 1505107}},
{f: 'AC-0000053', t: 'ip-00002', p: {eventId: 'CF-0000053', sourceRecordId: 'SRC-CF-0000053'}, s: {lastSeen: 2158377}},
{f: 'AC-0000054', t: 'ip-00008', p: {eventId: 'CF-0000054', sourceRecordId: 'SRC-CF-0000054'}, s: {lastSeen: 1025410}},
{f: 'AC-0000055', t: 'ip-00004', p: {eventId: 'CF-0000055', sourceRecordId: 'SRC-CF-0000055'}, s: {lastSeen: 1035022}},
{f: 'AC-0000056', t: 'ip-00002', p: {eventId: 'CF-0000056', sourceRecordId: 'SRC-CF-0000056'}, s: {lastSeen: 1394455}},
{f: 'AC-0000057', t: 'ip-00009', p: {eventId: 'CF-0000057', sourceRecordId: 'SRC-CF-0000057'}},
{f: 'AC-0000058', t: 'ip-00005', p: {eventId: 'CF-0000058', sourceRecordId: 'SRC-CF-0000058'}},
{f: 'AC-0000059', t: 'ip-00006', p: {eventId: 'CF-0000059', sourceRecordId: 'SRC-CF-0000059'}, s: {lastSeen: 1663726}},
{f: 'AC-0000050', t: 'ip-00010', p: {eventId: 'CF-0000060', sourceRecordId: 'SRC-CF-0000060'}, s: {lastSeen: 199261}},
{f: 'AC-0000051', t: 'ip-00010', p: {eventId: 'CF-0000061', sourceRecordId: 'SRC-CF-0000061'}, s: {lastSeen: 100483}},
{f: 'AC-0000052', t: 'ip-00010', p: {eventId: 'CF-0000062', sourceRecordId: 'SRC-CF-0000062'}, s: {lastSeen: 119242}},
{f: 'AC-0000053', t: 'ip-00010', p: {eventId: 'CF-0000063', sourceRecordId: 'SRC-CF-0000063'}, s: {lastSeen: 247315}},
{f: 'AC-0000054', t: 'ip-00010', p: {eventId: 'CF-0000064', sourceRecordId: 'SRC-CF-0000064'}, s: {lastSeen: 289687}},
{f: 'AC-0000055', t: 'ip-00010', p: {eventId: 'CF-0000065', sourceRecordId: 'SRC-CF-0000065'}, s: {lastSeen: 295529}}
] AS row
MATCH (a:`Account` {accountId: row.f})
MATCH (b:`IpAddress` {address: row.t})
MERGE (a)-[r:`CONNECTS_FROM` {eventId: row.p.eventId}]->(b)
SET r += row.p
SET r.lastSeen = CASE WHEN row.s.lastSeen IS NULL THEN r.lastSeen ELSE $now - duration({seconds: row.s.lastSeen}) END
;

// 60 of type INITIATED
UNWIND [
{f: 'AC-0000053', t: 'TX-0000000', p: {eventId: 'IN-0000000'}, s: {initiatedAt: 2102559}},
{f: 'AC-0000007', t: 'TX-0000001', p: {eventId: 'IN-0000001'}, s: {initiatedAt: 1379822}},
{f: 'AC-0000054', t: 'TX-0000002', p: {eventId: 'IN-0000002'}, s: {initiatedAt: 386564}},
{f: 'AC-0000018', t: 'TX-0000003', p: {eventId: 'IN-0000003'}, s: {initiatedAt: 1739178}},
{f: 'AC-0000029', t: 'TX-0000004', p: {eventId: 'IN-0000004'}, s: {initiatedAt: 2432804}},
{f: 'AC-0000006', t: 'TX-0000005', p: {eventId: 'IN-0000005'}, s: {initiatedAt: 313653}},
{f: 'AC-0000045', t: 'TX-0000006', p: {eventId: 'IN-0000006'}, s: {initiatedAt: 161232}},
{f: 'AC-0000016', t: 'TX-0000007', p: {eventId: 'IN-0000007'}, s: {initiatedAt: 2222351}},
{f: 'AC-0000012', t: 'TX-0000008', p: {eventId: 'IN-0000008'}, s: {initiatedAt: 1033699}},
{f: 'AC-0000030', t: 'TX-0000009', p: {eventId: 'IN-0000009'}, s: {initiatedAt: 129432}},
{f: 'AC-0000043', t: 'TX-0000010', p: {eventId: 'IN-0000010'}, s: {initiatedAt: 1319662}},
{f: 'AC-0000008', t: 'TX-0000011', p: {eventId: 'IN-0000011'}, s: {initiatedAt: 1081471}},
{f: 'AC-0000051', t: 'TX-0000012', p: {eventId: 'IN-0000012'}, s: {initiatedAt: 1351069}},
{f: 'AC-0000036', t: 'TX-0000013', p: {eventId: 'IN-0000013'}, s: {initiatedAt: 777506}},
{f: 'AC-0000019', t: 'TX-0000014', p: {eventId: 'IN-0000014'}, s: {initiatedAt: 1955762}},
{f: 'AC-0000043', t: 'TX-0000015', p: {eventId: 'IN-0000015'}, s: {initiatedAt: 1757111}},
{f: 'AC-0000011', t: 'TX-0000016', p: {eventId: 'IN-0000016'}, s: {initiatedAt: 700348}},
{f: 'AC-0000048', t: 'TX-0000017', p: {eventId: 'IN-0000017'}, s: {initiatedAt: 1674354}},
{f: 'AC-0000007', t: 'TX-0000018', p: {eventId: 'IN-0000018'}, s: {initiatedAt: 1020540}},
{f: 'AC-0000032', t: 'TX-0000019', p: {eventId: 'IN-0000019'}, s: {initiatedAt: 1919386}},
{f: 'AC-0000029', t: 'TX-0000020', p: {eventId: 'IN-0000020'}, s: {initiatedAt: 1227953}},
{f: 'AC-0000037', t: 'TX-0000021', p: {eventId: 'IN-0000021'}, s: {initiatedAt: 420912}},
{f: 'AC-0000011', t: 'TX-0000022', p: {eventId: 'IN-0000022'}, s: {initiatedAt: 1618749}},
{f: 'AC-0000001', t: 'TX-0000023', p: {eventId: 'IN-0000023'}, s: {initiatedAt: 1534051}},
{f: 'AC-0000010', t: 'TX-0000024', p: {eventId: 'IN-0000024'}, s: {initiatedAt: 200785}},
{f: 'AC-0000000', t: 'TX-0000025', p: {eventId: 'IN-0000025'}, s: {initiatedAt: 2446768}},
{f: 'AC-0000050', t: 'TX-0000026', p: {eventId: 'IN-0000026'}, s: {initiatedAt: 1114558}},
{f: 'AC-0000059', t: 'TX-0000027', p: {eventId: 'IN-0000027'}, s: {initiatedAt: 937883}},
{f: 'AC-0000009', t: 'TX-0000028', p: {eventId: 'IN-0000028'}, s: {initiatedAt: 812238}},
{f: 'AC-0000031', t: 'TX-0000029', p: {eventId: 'IN-0000029'}, s: {initiatedAt: 1416435}},
{f: 'AC-0000008', t: 'TX-0000030', p: {eventId: 'IN-0000030'}, s: {initiatedAt: 1342410}},
{f: 'AC-0000057', t: 'TX-0000031', p: {eventId: 'IN-0000031'}, s: {initiatedAt: 1816461}},
{f: 'AC-0000039', t: 'TX-0000032', p: {eventId: 'IN-0000032'}, s: {initiatedAt: 620508}},
{f: 'AC-0000030', t: 'TX-0000033', p: {eventId: 'IN-0000033'}, s: {initiatedAt: 487548}},
{f: 'AC-0000007', t: 'TX-0000034', p: {eventId: 'IN-0000034'}, s: {initiatedAt: 1174652}},
{f: 'AC-0000027', t: 'TX-0000035', p: {eventId: 'IN-0000035'}, s: {initiatedAt: 2149250}},
{f: 'AC-0000022', t: 'TX-0000036', p: {eventId: 'IN-0000036'}, s: {initiatedAt: 2203700}},
{f: 'AC-0000000', t: 'TX-0000037', p: {eventId: 'IN-0000037'}, s: {initiatedAt: 2580810}},
{f: 'AC-0000002', t: 'TX-0000038', p: {eventId: 'IN-0000038'}, s: {initiatedAt: 2358483}},
{f: 'AC-0000051', t: 'TX-0000039', p: {eventId: 'IN-0000039'}, s: {initiatedAt: 258928}},
{f: 'AC-0000006', t: 'TX-0000040', p: {eventId: 'IN-0000040'}, s: {initiatedAt: 290973}},
{f: 'AC-0000037', t: 'TX-0000041', p: {eventId: 'IN-0000041'}, s: {initiatedAt: 2047988}},
{f: 'AC-0000059', t: 'TX-0000042', p: {eventId: 'IN-0000042'}, s: {initiatedAt: 1126090}},
{f: 'AC-0000042', t: 'TX-0000043', p: {eventId: 'IN-0000043'}, s: {initiatedAt: 1636452}},
{f: 'AC-0000033', t: 'TX-0000044', p: {eventId: 'IN-0000044'}, s: {initiatedAt: 2378871}},
{f: 'AC-0000028', t: 'TX-0000045', p: {eventId: 'IN-0000045'}, s: {initiatedAt: 1950937}},
{f: 'AC-0000057', t: 'TX-0000046', p: {eventId: 'IN-0000046'}, s: {initiatedAt: 1185859}},
{f: 'AC-0000042', t: 'TX-0000047', p: {eventId: 'IN-0000047'}, s: {initiatedAt: 1431818}},
{f: 'AC-0000005', t: 'TX-0000048', p: {eventId: 'IN-0000048'}, s: {initiatedAt: 662554}},
{f: 'AC-0000046', t: 'TX-0000049', p: {eventId: 'IN-0000049'}, s: {initiatedAt: 1023506}},
{f: 'AC-0000050', t: 'TX-0000050', p: {eventId: 'IN-0000050'}, s: {initiatedAt: 209355}},
{f: 'AC-0000050', t: 'TX-0000051', p: {eventId: 'IN-0000051'}, s: {initiatedAt: 100989}},
{f: 'AC-0000050', t: 'TX-0000052', p: {eventId: 'IN-0000052'}, s: {initiatedAt: 243683}},
{f: 'AC-0000050', t: 'TX-0000053', p: {eventId: 'IN-0000053'}, s: {initiatedAt: 160586}},
{f: 'AC-0000050', t: 'TX-0000054', p: {eventId: 'IN-0000054'}, s: {initiatedAt: 192131}},
{f: 'AC-0000050', t: 'TX-0000055', p: {eventId: 'IN-0000055'}, s: {initiatedAt: 134394}},
{f: 'AC-0000050', t: 'TX-0000056', p: {eventId: 'IN-0000056'}, s: {initiatedAt: 196171}},
{f: 'AC-0000050', t: 'TX-0000057', p: {eventId: 'IN-0000057'}, s: {initiatedAt: 166312}},
{f: 'AC-0000050', t: 'TX-0000058', p: {eventId: 'IN-0000058'}, s: {initiatedAt: 242915}},
{f: 'AC-0000050', t: 'TX-0000059', p: {eventId: 'IN-0000059'}, s: {initiatedAt: 159872}}
] AS row
MATCH (a:`Account` {accountId: row.f})
MATCH (b:`Transaction` {transactionId: row.t})
MERGE (a)-[r:`INITIATED` {eventId: row.p.eventId}]->(b)
SET r += row.p
SET r.initiatedAt = CASE WHEN row.s.initiatedAt IS NULL THEN r.initiatedAt ELSE $now - duration({seconds: row.s.initiatedAt}) END
;

// 60 of type PAID_TO
UNWIND [
{f: 'TX-0000000', t: 'MR-0000', p: {}},
{f: 'TX-0000001', t: 'MR-0000', p: {}},
{f: 'TX-0000002', t: 'MR-0000', p: {}},
{f: 'TX-0000003', t: 'MR-0000', p: {}},
{f: 'TX-0000004', t: 'MR-0000', p: {}},
{f: 'TX-0000005', t: 'MR-0000', p: {}},
{f: 'TX-0000006', t: 'MR-0000', p: {}},
{f: 'TX-0000007', t: 'MR-0000', p: {}},
{f: 'TX-0000008', t: 'MR-0000', p: {}},
{f: 'TX-0000009', t: 'MR-0000', p: {}},
{f: 'TX-0000010', t: 'MR-0000', p: {}},
{f: 'TX-0000011', t: 'MR-0000', p: {}},
{f: 'TX-0000012', t: 'MR-0000', p: {}},
{f: 'TX-0000013', t: 'MR-0000', p: {}},
{f: 'TX-0000014', t: 'MR-0000', p: {}},
{f: 'TX-0000015', t: 'MR-0000', p: {}},
{f: 'TX-0000016', t: 'MR-0000', p: {}},
{f: 'TX-0000017', t: 'MR-0000', p: {}},
{f: 'TX-0000018', t: 'MR-0000', p: {}},
{f: 'TX-0000019', t: 'MR-0000', p: {}},
{f: 'TX-0000020', t: 'MR-0000', p: {}},
{f: 'TX-0000021', t: 'MR-0000', p: {}},
{f: 'TX-0000022', t: 'MR-0000', p: {}},
{f: 'TX-0000023', t: 'MR-0000', p: {}},
{f: 'TX-0000024', t: 'MR-0000', p: {}},
{f: 'TX-0000025', t: 'MR-0000', p: {}},
{f: 'TX-0000026', t: 'MR-0000', p: {}},
{f: 'TX-0000027', t: 'MR-0000', p: {}},
{f: 'TX-0000028', t: 'MR-0000', p: {}},
{f: 'TX-0000029', t: 'MR-0000', p: {}},
{f: 'TX-0000030', t: 'MR-0000', p: {}},
{f: 'TX-0000031', t: 'MR-0000', p: {}},
{f: 'TX-0000032', t: 'MR-0000', p: {}},
{f: 'TX-0000033', t: 'MR-0000', p: {}},
{f: 'TX-0000034', t: 'MR-0000', p: {}},
{f: 'TX-0000035', t: 'MR-0000', p: {}},
{f: 'TX-0000036', t: 'MR-0000', p: {}},
{f: 'TX-0000037', t: 'MR-0000', p: {}},
{f: 'TX-0000038', t: 'MR-0000', p: {}},
{f: 'TX-0000039', t: 'MR-0000', p: {}},
{f: 'TX-0000040', t: 'MR-0003', p: {}},
{f: 'TX-0000041', t: 'MR-0001', p: {}},
{f: 'TX-0000042', t: 'MR-0003', p: {}},
{f: 'TX-0000043', t: 'MR-0004', p: {}},
{f: 'TX-0000044', t: 'MR-0006', p: {}},
{f: 'TX-0000045', t: 'MR-0007', p: {}},
{f: 'TX-0000046', t: 'MR-0003', p: {}},
{f: 'TX-0000047', t: 'MR-0002', p: {}},
{f: 'TX-0000048', t: 'MR-0001', p: {}},
{f: 'TX-0000049', t: 'MR-0006', p: {}},
{f: 'TX-0000050', t: 'MR-0001', p: {}},
{f: 'TX-0000051', t: 'MR-0007', p: {}},
{f: 'TX-0000052', t: 'MR-0004', p: {}},
{f: 'TX-0000053', t: 'MR-0001', p: {}},
{f: 'TX-0000054', t: 'MR-0003', p: {}},
{f: 'TX-0000055', t: 'MR-0003', p: {}},
{f: 'TX-0000056', t: 'MR-0006', p: {}},
{f: 'TX-0000057', t: 'MR-0002', p: {}},
{f: 'TX-0000058', t: 'MR-0006', p: {}},
{f: 'TX-0000059', t: 'MR-0005', p: {}}
] AS row
MATCH (a:`Transaction` {transactionId: row.f})
MATCH (b:`Merchant` {merchantId: row.t})
MERGE (a)-[r:`PAID_TO`]->(b)
SET r += row.p
;

// 19 of type TRANSFERRED_TO
UNWIND [
{f: 'AC-0000004', t: 'AC-0000055', p: {}, s: {transferredAt: 732887}},
{f: 'AC-0000006', t: 'AC-0000033', p: {}, s: {transferredAt: 1609833}},
{f: 'AC-0000008', t: 'AC-0000043', p: {}, s: {transferredAt: 2460393}},
{f: 'AC-0000009', t: 'AC-0000015', p: {}, s: {transferredAt: 2446882}},
{f: 'AC-0000016', t: 'AC-0000038', p: {}, s: {transferredAt: 2379131}},
{f: 'AC-0000019', t: 'AC-0000054', p: {}, s: {transferredAt: 247469}},
{f: 'AC-0000021', t: 'AC-0000057', p: {}, s: {transferredAt: 2588185}},
{f: 'AC-0000022', t: 'AC-0000016', p: {}, s: {transferredAt: 1848574}},
{f: 'AC-0000023', t: 'AC-0000036', p: {}, s: {transferredAt: 2236503}},
{f: 'AC-0000024', t: 'AC-0000016', p: {}, s: {transferredAt: 623400}},
{f: 'AC-0000030', t: 'AC-0000029', p: {}, s: {transferredAt: 447583}},
{f: 'AC-0000031', t: 'AC-0000016', p: {}, s: {transferredAt: 2557265}},
{f: 'AC-0000032', t: 'AC-0000020', p: {}, s: {transferredAt: 1018316}},
{f: 'AC-0000033', t: 'AC-0000045', p: {}, s: {transferredAt: 2250188}},
{f: 'AC-0000034', t: 'AC-0000002', p: {}, s: {transferredAt: 188197}},
{f: 'AC-0000035', t: 'AC-0000005', p: {}, s: {transferredAt: 238128}},
{f: 'AC-0000040', t: 'AC-0000041', p: {}, s: {transferredAt: 143954}},
{f: 'AC-0000041', t: 'AC-0000042', p: {}, s: {transferredAt: 142298}},
{f: 'AC-0000042', t: 'AC-0000040', p: {}, s: {transferredAt: 140862}}
] AS row
MATCH (a:`Account` {accountId: row.f})
MATCH (b:`Account` {accountId: row.t})
MERGE (a)-[r:`TRANSFERRED_TO`]->(b)
SET r += row.p
SET r.transferredAt = CASE WHEN row.s.transferredAt IS NULL THEN r.transferredAt ELSE $now - duration({seconds: row.s.transferredAt}) END
;
```

### `config/neburyx.yaml` for the banking-fraud pack

Save as `neburyx.yaml` in the `config` sub-folder of the Compose folder, in place of the sample. **Change nothing.** It reaches the throwaway Neo4j at `bolt://demo-banking-graph:7687`, which is why step 2 names the container `demo-banking-graph`.

```yaml
sources:
  - id: banking-demo
    uri: "bolt://demo-banking-graph:7687"
    database: neo4j
    auth: { kind: basic, username_env: DEMO_NEO4J_USER, password_env: DEMO_NEO4J_PASSWORD }
    synthetic: true
    vocabulary: { case_ref: "Referral" }

    entities:
      - type: account
        label: Account
        description: "A bank account that holds a balance and takes part in transfers and payments."
        stable_id: accountId
        analysis_role: actor
        title: "Account {accountId}"
        search: [accountId, holderName]
        pii: [{ property: holderName, class: name }, { property: phone, class: phone }]
        filterable: [status, accountKind]
        display: { icon: money, key_properties: [accountKind, status, openedOn], state_property: status }
      - type: customer
        label: Customer
        description: "A person or business that holds one or more accounts with the bank."
        stable_id: customerId
        title: "{fullName}"
        search: [customerId, fullName]
        pii: [{ property: fullName, class: name }, { property: dateOfBirth, class: date }, { property: phone, class: phone }]
        reference: [authId]
        screening: { names: [fullName], identifiers: [{ property: phone, kind: phone }] }
        link: "https://records.example.test/customers/{customerId}"
        display: { icon: person, key_properties: [customerId, segment] }
      - type: device
        label: Device
        description: "A phone, computer or other device that was used to reach the bank's services."
        stable_id: fingerprint
        analysis_role: identifier
        search: [fingerprint]
        filterable: [platform]
        display: { icon: terminal, key_properties: [platform, firstSeen] }
      - type: ip_address
        label: IpAddress
        description: "A network address from which the bank's services were reached."
        stable_id: address
        analysis_role: identifier
        search: [address]
        filterable: [network]
        display: { name: IP address, icon: network, key_properties: [address, network] }
      - type: transaction
        label: Transaction
        description: "One movement of money recorded by the bank, with an amount and a time."
        stable_id: transactionId
        title: "Transaction {transactionId}"
        search: [transactionId]
        reference: [paymentRef]
        filterable: [status, channel, amount]
        property_display: { amount: { label: amount, unit: USD } }
        kinds: { amount: number }
        display: { icon: document, key_properties: [amount, channel, status], state_property: status }
      - type: merchant
        label: Merchant
        description: "A business that receives payments."
        stable_id: merchantId
        title: "{name}"
        search: [merchantId, name]
        filterable: [category]
        display: { icon: storefront, key_properties: [name, category] }

    relationships:
      - type: HOLDS_ACCOUNT
        from: customer
        to: account
        description: "The customer holds the account."
      - type: USES_DEVICE
        from: account
        to: device
        description: "The account was used from the device."
        stable_id: eventId
        observed_at: lastSeen
        evidence: [sourceRecordId]
        filterable: [channel]
        evidence_link: "https://events.example.test/records/{sourceRecordId}"
      - type: CONNECTS_FROM
        from: account
        to: ip_address
        description: "The device reached the bank's services from the network address."
        stable_id: eventId
        observed_at: lastSeen
        evidence: [sourceRecordId]
        evidence_link: "https://events.example.test/records/{sourceRecordId}"
      - type: INITIATED
        from: account
        to: transaction
        description: "The account started the transaction."
        stable_id: eventId
        observed_at: initiatedAt
      - type: PAID_TO
        from: transaction
        to: merchant
        description: "The transaction paid the merchant."
      - type: TRANSFERRED_TO
        from: account
        to: account
        description: "The transaction moved money to the account."
        observed_at: transferredAt

    derived:
      - id: shared-device
        from: account
        to: account
        via: [USES_DEVICE, device, USES_DEVICE]
        rule_version: 1
        stop_list_property: isShared
      - id: shared-address
        from: account
        to: account
        via: [CONNECTS_FROM, ip_address, CONNECTS_FROM]
        rule_version: 1
        stop_list_property: isShared

    patterns:
      - id: shared-devices
        name: "Shared devices"
        template: shared-attribute
        bind: { anchor: account, attribute: device, via: USES_DEVICE }
        labels: { anchor: "Starting account", limit: "Max matching accounts" }
      - id: shared-addresses
        name: "Shared addresses"
        template: shared-attribute
        bind: { anchor: account, attribute: ip_address, via: CONNECTS_FROM }
        labels: { anchor: "Starting account", limit: "Max matching accounts" }
      - id: connected-accounts
        name: "Connected accounts"
        template: linked-entities
        bind: { anchor: account, target: account, via: TRANSFERRED_TO }
        labels: { anchor: "Starting account", limit: "Max connected accounts" }
      # Built-in typologies, written from public typology descriptions (see docs/aml-typologies.md). Each is a definition in this mapping's own types; the numbers are samples an operator changes here.
      - id: fan-out
        name: "Fan-out"
        description: "One account sends to many accounts."
        group: "AML typologies"
        tag: "AML"
        definition:
          anchorType: account
          steps:
            - { relationshipTypes: [TRANSFERRED_TO], direction: out, arrivesAt: account, fan: { atLeast: 10 } }
      - id: fan-in
        name: "Fan-in"
        description: "Many accounts send to one account."
        group: "AML typologies"
        tag: "AML"
        definition:
          anchorType: account
          steps:
            - { relationshipTypes: [TRANSFERRED_TO], direction: in, arrivesAt: account, fan: { atLeast: 10 } }
      - id: cycles
        name: "Cycles"
        description: "Money leaves an account and comes back to it."
        group: "AML typologies"
        tag: "AML"
        definition:
          anchorType: account
          steps:
            - { relationshipTypes: [TRANSFERRED_TO], direction: out, arrivesAt: account }
            - { relationshipTypes: [TRANSFERRED_TO], direction: out, arrivesAt: account }
            - { relationshipTypes: [TRANSFERRED_TO], direction: out, arrivesAt: account, closesAtAnchor: true }
      - id: rapid-pass-through
        name: "Rapid pass-through"
        description: "Money arrives and leaves again within 24 hours."
        group: "AML typologies"
        tag: "AML"
        definition:
          anchorType: account
          steps:
            - { relationshipTypes: [TRANSFERRED_TO], direction: out, arrivesAt: account }
            - { relationshipTypes: [TRANSFERRED_TO], direction: out, arrivesAt: account, after: previous, within: { hours: 24 } }
    style_rules:
      - id: frozen-account
        label: Frozen account
        applies_to: account
        when: { property: status, op: eq, value: frozen }
        effect: { badge: amber }
      - id: large-transaction
        label: Large transaction
        applies_to: transaction
        when: { property: amount, op: gt, value: 4000 }
        effect: { size: larger }
      - id: reversed-transaction
        label: Reversed transaction
        applies_to: transaction
        when: { property: status, op: eq, value: reversed }
        effect: { color: red }
```

## The insurance pack

### `demo-data.cypher` for the insurance-claims pack

Save as `demo-data.cypher` in the Compose folder. **Change nothing.** It makes 266 nodes of made-up data. Run it as [step 3](try-with-demo-data.md#step-3-load-the-demo-data) says.

```cypher
// Synthetic demo data for Neburyx. Every name and number in it is made up.
// Source: insurance-demo. Seed: 20261201.
// Run it with cypher-shell against a Neo4j 5 database. It can be run again: it merges nodes by their stable ID and relationships by their stable ID
// (or by their two ends), so a second run adds nothing, and moves every date and time to the day it runs.
// It writes only nodes and relationships of the labels and types below. Use a database you can afford to write to.

// The constraints and indexes the mapping and the app need.
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Claim`) REQUIRE n.`claimNumber` IS UNIQUE;
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Policy`) REQUIRE n.`policyNumber` IS UNIQUE;
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Claimant`) REQUIRE n.`claimantId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR (n:`Claimant`) ON (n.`fullName`);
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Vehicle`) REQUIRE n.`vin` IS UNIQUE;
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Repairer`) REQUIRE n.`repairerId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR (n:`Repairer`) ON (n.`name`);
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Address`) REQUIRE n.`addressId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR (n:`Address`) ON (n.`line1`);
CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Phone`) REQUIRE n.`number` IS UNIQUE;
CREATE CONSTRAINT IF NOT EXISTS FOR ()-[r:`FILED_BY`]-() REQUIRE r.`eventId` IS UNIQUE;
CREATE INDEX IF NOT EXISTS FOR ()-[r:`FILED_BY`]-() ON (r.`sourceRecordId`);
CREATE INDEX IF NOT EXISTS FOR ()-[r:`FILED_BY`]-() ON (r.`filedAt`);

// The moment the script runs; every date and time below is a distance from it.
:param now => datetime();

// 60 of type claim
UNWIND [
{p: {claimNumber: 'CL-000000', lossType: 'glass', status: 'open'}, d: {filedOn: 27}},
{p: {claimNumber: 'CL-000001', lossType: 'theft', status: 'open'}, d: {filedOn: 55}},
{p: {claimNumber: 'CL-000002', lossType: 'water', status: 'review'}, d: {filedOn: 0}},
{p: {claimNumber: 'CL-000003', lossType: 'collision', status: 'open'}, d: {filedOn: 10}},
{p: {claimNumber: 'CL-000004', lossType: 'water', status: 'open'}, d: {filedOn: 58}},
{p: {claimNumber: 'CL-000005', lossType: 'glass', status: 'settled'}, d: {filedOn: 37}},
{p: {claimNumber: 'CL-000006', lossType: 'collision', status: 'settled'}, d: {filedOn: 47}},
{p: {claimNumber: 'CL-000007', lossType: 'fire', status: 'open'}, d: {filedOn: 24}},
{p: {claimNumber: 'CL-000008', lossType: 'collision', status: 'open'}, d: {filedOn: 51}},
{p: {claimNumber: 'CL-000009', lossType: 'theft', status: 'open'}, d: {filedOn: 43}},
{p: {claimNumber: 'CL-000010', lossType: 'theft', status: 'settled'}, d: {filedOn: 54}},
{p: {claimNumber: 'CL-000011', lossType: 'glass', status: 'open'}, d: {filedOn: 58}},
{p: {claimNumber: 'CL-000012', lossType: 'theft', status: 'open'}, d: {filedOn: 17}},
{p: {claimNumber: 'CL-000013', lossType: 'water', status: 'denied'}, d: {filedOn: 22}},
{p: {claimNumber: 'CL-000014', lossType: 'water', status: 'review'}, d: {filedOn: 5}},
{p: {claimNumber: 'CL-000015', lossType: 'fire', status: 'open'}, d: {filedOn: 54}},
{p: {claimNumber: 'CL-000016', lossType: 'theft', status: 'settled'}, d: {filedOn: 36}},
{p: {claimNumber: 'CL-000017', lossType: 'theft', status: 'open'}, d: {filedOn: 6}},
{p: {claimNumber: 'CL-000018', lossType: 'theft', status: 'settled'}, d: {filedOn: 35}},
{p: {claimNumber: 'CL-000019', lossType: 'water', status: 'review'}, d: {filedOn: 18}},
{p: {claimNumber: 'CL-000020', lossType: 'fire', status: 'settled'}, d: {filedOn: 6}},
{p: {claimNumber: 'CL-000021', lossType: 'theft', status: 'review'}, d: {filedOn: 28}},
{p: {claimNumber: 'CL-000022', lossType: 'fire', status: 'settled'}, d: {filedOn: 49}},
{p: {claimNumber: 'CL-000023', lossType: 'collision', status: 'denied'}, d: {filedOn: 3}},
{p: {claimNumber: 'CL-000024', lossType: 'theft', status: 'open'}, d: {filedOn: 19}},
{p: {claimNumber: 'CL-000025', lossType: 'glass', status: 'settled'}, d: {filedOn: 50}},
{p: {claimNumber: 'CL-000026', lossType: 'glass', status: 'denied'}, d: {filedOn: 8}},
{p: {claimNumber: 'CL-000027', lossType: 'collision', status: 'open'}, d: {filedOn: 43}},
{p: {claimNumber: 'CL-000028', lossType: 'collision', status: 'settled'}, d: {filedOn: 54}},
{p: {claimNumber: 'CL-000029', lossType: 'theft', status: 'open'}, d: {filedOn: 43}},
{p: {claimNumber: 'CL-000030', lossType: 'theft', status: 'review'}, d: {filedOn: 31}},
{p: {claimNumber: 'CL-000031', lossType: 'theft', status: 'settled'}, d: {filedOn: 31}},
{p: {claimNumber: 'CL-000032', lossType: 'fire', status: 'review'}, d: {filedOn: 19}},
{p: {claimNumber: 'CL-000033', lossType: 'water', status: 'open'}, d: {filedOn: 9}},
{p: {claimNumber: 'CL-000034', lossType: 'water', status: 'settled'}, d: {filedOn: 24}},
{p: {claimNumber: 'CL-000035', lossType: 'fire', status: 'settled'}, d: {filedOn: 55}},
{p: {claimNumber: 'CL-000036', lossType: 'collision', status: 'open'}, d: {filedOn: 45}},
{p: {claimNumber: 'CL-000037', lossType: 'theft', status: 'settled'}, d: {filedOn: 43}},
{p: {claimNumber: 'CL-000038', lossType: 'collision', status: 'review'}, d: {filedOn: 49}},
{p: {claimNumber: 'CL-000039', lossType: 'fire', status: 'denied'}, d: {filedOn: 29}},
{p: {claimNumber: 'CL-000040', lossType: 'fire', status: 'review'}, d: {filedOn: 5}},
{p: {claimNumber: 'CL-000041', lossType: 'glass', status: 'review'}, d: {filedOn: 27}},
{p: {claimNumber: 'CL-000042', lossType: 'fire', status: 'review'}, d: {filedOn: 24}},
{p: {claimNumber: 'CL-000043', lossType: 'glass', status: 'review'}, d: {filedOn: 44}},
{p: {claimNumber: 'CL-000044', lossType: 'theft', status: 'settled'}, d: {filedOn: 60}},
{p: {claimNumber: 'CL-000045', lossType: 'glass', status: 'settled'}, d: {filedOn: 3}},
{p: {claimNumber: 'CL-000046', lossType: 'fire', status: 'settled'}, d: {filedOn: 54}},
{p: {claimNumber: 'CL-000047', lossType: 'fire', status: 'denied'}, d: {filedOn: 57}},
{p: {claimNumber: 'CL-000048', lossType: 'collision', status: 'denied'}, d: {filedOn: 48}},
{p: {claimNumber: 'CL-000049', lossType: 'glass', status: 'settled'}, d: {filedOn: 48}},
{p: {claimNumber: 'CL-000050', lossType: 'glass', status: 'denied'}, d: {filedOn: 7}},
{p: {claimNumber: 'CL-000051', lossType: 'water', status: 'open'}, d: {filedOn: 21}},
{p: {claimNumber: 'CL-000052', lossType: 'water', status: 'open'}, d: {filedOn: 15}},
{p: {claimNumber: 'CL-000053', lossType: 'fire', status: 'denied'}, d: {filedOn: 22}},
{p: {claimNumber: 'CL-000054', lossType: 'collision', status: 'settled'}, d: {filedOn: 43}},
{p: {claimNumber: 'CL-000055', lossType: 'water', status: 'open'}, d: {filedOn: 8}},
{p: {claimNumber: 'CL-000056', lossType: 'fire', status: 'review'}, d: {filedOn: 35}},
{p: {claimNumber: 'CL-000057', lossType: 'theft', status: 'settled'}, d: {filedOn: 32}},
{p: {claimNumber: 'CL-000058', lossType: 'glass', status: 'denied'}, d: {filedOn: 28}},
{p: {claimNumber: 'CL-000059', lossType: 'theft', status: 'settled'}, d: {filedOn: 20}}
] AS row
MERGE (n:`Claim` {claimNumber: row.p.claimNumber})
SET n += row.p
SET n.filedOn = CASE WHEN row.d.filedOn IS NULL THEN n.filedOn ELSE date($now) - duration({days: row.d.filedOn}) END
;

// 40 of type policy
UNWIND [
{p: {cover: 'standard', policyNumber: 'PO-000000'}, d: {startedOn: 2661}},
{p: {cover: 'basic', policyNumber: 'PO-000001'}, d: {startedOn: 2321}},
{p: {cover: 'premium', policyNumber: 'PO-000002'}, d: {startedOn: 2682}},
{p: {cover: 'basic', policyNumber: 'PO-000003'}, d: {startedOn: 868}},
{p: {cover: 'basic', policyNumber: 'PO-000004'}, d: {startedOn: 455}},
{p: {cover: 'basic', policyNumber: 'PO-000005'}, d: {startedOn: 2099}},
{p: {cover: 'basic', policyNumber: 'PO-000006'}, d: {startedOn: 2686}},
{p: {cover: 'standard', policyNumber: 'PO-000007'}, d: {startedOn: 1847}},
{p: {cover: 'basic', policyNumber: 'PO-000008'}, d: {startedOn: 1068}},
{p: {cover: 'basic', policyNumber: 'PO-000009'}, d: {startedOn: 1929}},
{p: {cover: 'basic', policyNumber: 'PO-000010'}, d: {startedOn: 1206}},
{p: {cover: 'basic', policyNumber: 'PO-000011'}, d: {startedOn: 111}},
{p: {cover: 'premium', policyNumber: 'PO-000012'}, d: {startedOn: 2477}},
{p: {cover: 'basic', policyNumber: 'PO-000013'}, d: {startedOn: 866}},
{p: {cover: 'premium', policyNumber: 'PO-000014'}, d: {startedOn: 878}},
{p: {cover: 'premium', policyNumber: 'PO-000015'}, d: {startedOn: 312}},
{p: {cover: 'standard', policyNumber: 'PO-000016'}, d: {startedOn: 675}},
{p: {cover: 'basic', policyNumber: 'PO-000017'}, d: {startedOn: 1683}},
{p: {cover: 'basic', policyNumber: 'PO-000018'}, d: {startedOn: 956}},
{p: {cover: 'basic', policyNumber: 'PO-000019'}, d: {startedOn: 1009}},
{p: {cover: 'basic', policyNumber: 'PO-000020'}, d: {startedOn: 2520}},
{p: {cover: 'basic', policyNumber: 'PO-000021'}, d: {startedOn: 1140}},
{p: {cover: 'basic', policyNumber: 'PO-000022'}, d: {startedOn: 264}},
{p: {cover: 'standard', policyNumber: 'PO-000023'}, d: {startedOn: 2684}},
{p: {cover: 'premium', policyNumber: 'PO-000024'}, d: {startedOn: 2586}},
{p: {cover: 'basic', policyNumber: 'PO-000025'}, d: {startedOn: 2568}},
{p: {cover: 'premium', policyNumber: 'PO-000026'}, d: {startedOn: 1286}},
{p: {cover: 'standard', policyNumber: 'PO-000027'}, d: {startedOn: 448}},
{p: {cover: 'premium', policyNumber: 'PO-000028'}, d: {startedOn: 962}},
{p: {cover: 'standard', policyNumber: 'PO-000029'}, d: {startedOn: 1037}},
{p: {cover: 'basic', policyNumber: 'PO-000030'}, d: {startedOn: 220}},
{p: {cover: 'basic', policyNumber: 'PO-000031'}, d: {startedOn: 332}},
{p: {cover: 'premium', policyNumber: 'PO-000032'}, d: {startedOn: 1911}},
{p: {cover: 'standard', policyNumber: 'PO-000033'}, d: {startedOn: 232}},
{p: {cover: 'basic', policyNumber: 'PO-000034'}, d: {startedOn: 831}},
{p: {cover: 'standard', policyNumber: 'PO-000035'}, d: {startedOn: 2346}},
{p: {cover: 'basic', policyNumber: 'PO-000036'}, d: {startedOn: 2343}},
{p: {cover: 'basic', policyNumber: 'PO-000037'}, d: {startedOn: 1199}},
{p: {cover: 'basic', policyNumber: 'PO-000038'}, d: {startedOn: 637}},
{p: {cover: 'premium', policyNumber: 'PO-000039'}, d: {startedOn: 887}}
] AS row
MERGE (n:`Policy` {policyNumber: row.p.policyNumber})
SET n += row.p
SET n.startedOn = CASE WHEN row.d.startedOn IS NULL THEN n.startedOn ELSE date($now) - duration({days: row.d.startedOn}) END
;

// 50 of type claimant
UNWIND [
{p: {claimantId: 'CT-00000', fullName: 'Mara Hale'}},
{p: {claimantId: 'CT-00001', fullName: 'Dara Marsh'}},
{p: {claimantId: 'CT-00002', fullName: 'Cleo Ives'}},
{p: {claimantId: 'CT-00003', fullName: 'Dara Fenn'}},
{p: {claimantId: 'CT-00004', fullName: 'Kira Birch'}},
{p: {claimantId: 'CT-00005', fullName: 'Ivo Gale'}},
{p: {claimantId: 'CT-00006', fullName: 'Hana Fenn'}},
{p: {claimantId: 'CT-00007', fullName: 'Orla Elm'}},
{p: {claimantId: 'CT-00008', fullName: 'Eli Hale'}},
{p: {claimantId: 'CT-00009', fullName: 'Nico Birch'}},
{p: {claimantId: 'CT-00010', fullName: 'Jun Alder'}},
{p: {claimantId: 'CT-00011', fullName: 'Kira Birch'}},
{p: {claimantId: 'CT-00012', fullName: 'Cleo Park'}},
{p: {claimantId: 'CT-00013', fullName: 'Bram Hale'}},
{p: {claimantId: 'CT-00014', fullName: 'Pia Ives'}},
{p: {claimantId: 'CT-00015', fullName: 'Pia Hale'}},
{p: {claimantId: 'CT-00016', fullName: 'Pia Lowe'}},
{p: {claimantId: 'CT-00017', fullName: 'Jun Hale'}},
{p: {claimantId: 'CT-00018', fullName: 'Ada Fenn'}},
{p: {claimantId: 'CT-00019', fullName: 'Leo Hale'}},
{p: {claimantId: 'CT-00020', fullName: 'Jun Birch'}},
{p: {claimantId: 'CT-00021', fullName: 'Gus Marsh'}},
{p: {claimantId: 'CT-00022', fullName: 'Gus Gale'}},
{p: {claimantId: 'CT-00023', fullName: 'Orla Hale'}},
{p: {claimantId: 'CT-00024', fullName: 'Dara Nash'}},
{p: {claimantId: 'CT-00025', fullName: 'Leo Lowe'}},
{p: {claimantId: 'CT-00026', fullName: 'Ivo Park'}},
{p: {claimantId: 'CT-00027', fullName: 'Ivo Hale'}},
{p: {claimantId: 'CT-00028', fullName: 'Faye Alder'}},
{p: {claimantId: 'CT-00029', fullName: 'Faye Birch'}},
{p: {claimantId: 'CT-00030', fullName: 'Ivo Knox'}},
{p: {claimantId: 'CT-00031', fullName: 'Eli Ives'}},
{p: {claimantId: 'CT-00032', fullName: 'Bram Hale'}},
{p: {claimantId: 'CT-00033', fullName: 'Nico Knox'}},
{p: {claimantId: 'CT-00034', fullName: 'Dara Fenn'}},
{p: {claimantId: 'CT-00035', fullName: 'Cleo Ives'}},
{p: {claimantId: 'CT-00036', fullName: 'Leo Nash'}},
{p: {claimantId: 'CT-00037', fullName: 'Pia Orr'}},
{p: {claimantId: 'CT-00038', fullName: 'Ivo Knox'}},
{p: {claimantId: 'CT-00039', fullName: 'Eli Ives'}},
{p: {claimantId: 'CT-00040', fullName: 'Cleo Elm'}},
{p: {claimantId: 'CT-00041', fullName: 'Dara Dunn'}},
{p: {claimantId: 'CT-00042', fullName: 'Leo Dunn'}},
{p: {claimantId: 'CT-00043', fullName: 'Leo Hale'}},
{p: {claimantId: 'CT-00044', fullName: 'Eli Marsh'}},
{p: {claimantId: 'CT-00045', fullName: 'Orla Gale'}},
{p: {claimantId: 'CT-00046', fullName: 'Kira Alder'}},
{p: {claimantId: 'CT-00047', fullName: 'Faye Marsh'}},
{p: {claimantId: 'CT-00048', fullName: 'Eli Nash'}},
{p: {claimantId: 'CT-00049', fullName: 'Jun Jett'}}
] AS row
MERGE (n:`Claimant` {claimantId: row.p.claimantId})
SET n += row.p
;

// 30 of type vehicle
UNWIND [
{p: {make: 'Corvid', model: 'Sedan', vin: 'VIN-00000000', year: 2006}},
{p: {make: 'Dyno', model: 'Van', vin: 'VIN-00000001', year: 2017}},
{p: {make: 'Corvid', model: 'Van', vin: 'VIN-00000002', year: 2022}},
{p: {make: 'Corvid', model: 'Truck', vin: 'VIN-00000003', year: 2011}},
{p: {make: 'Corvid', model: 'Hatch', vin: 'VIN-00000004', year: 2021}},
{p: {make: 'Dyno', model: 'Truck', vin: 'VIN-00000005', year: 2020}},
{p: {make: 'Dyno', model: 'Sedan', vin: 'VIN-00000006', year: 2006}},
{p: {make: 'Borealis', model: 'Van', vin: 'VIN-00000007', year: 2015}},
{p: {make: 'Acme', model: 'Hatch', vin: 'VIN-00000008', year: 2025}},
{p: {make: 'Acme', model: 'Sedan', vin: 'VIN-00000009', year: 2011}},
{p: {make: 'Borealis', model: 'Sedan', vin: 'VIN-00000010', year: 2008}},
{p: {make: 'Acme', model: 'Hatch', vin: 'VIN-00000011', year: 2025}},
{p: {make: 'Corvid', model: 'Sedan', vin: 'VIN-00000012', year: 2005}},
{p: {make: 'Acme', model: 'Van', vin: 'VIN-00000013', year: 2015}},
{p: {make: 'Acme', model: 'Sedan', vin: 'VIN-00000014', year: 2022}},
{p: {make: 'Borealis', model: 'Van', vin: 'VIN-00000015', year: 2007}},
{p: {make: 'Acme', model: 'Hatch', vin: 'VIN-00000016', year: 2023}},
{p: {make: 'Borealis', model: 'Hatch', vin: 'VIN-00000017', year: 2020}},
{p: {make: 'Corvid', model: 'Van', vin: 'VIN-00000018', year: 2006}},
{p: {make: 'Corvid', model: 'Truck', vin: 'VIN-00000019', year: 2007}},
{p: {make: 'Acme', model: 'Hatch', vin: 'VIN-00000020', year: 2016}},
{p: {make: 'Acme', model: 'Van', vin: 'VIN-00000021', year: 2006}},
{p: {make: 'Dyno', model: 'Van', vin: 'VIN-00000022', year: 2025}},
{p: {make: 'Acme', model: 'Sedan', vin: 'VIN-00000023', year: 2009}},
{p: {make: 'Dyno', model: 'Sedan', vin: 'VIN-00000024', year: 2023}},
{p: {make: 'Corvid', model: 'Van', vin: 'VIN-00000025', year: 2007}},
{p: {make: 'Acme', model: 'Truck', vin: 'VIN-00000026', year: 2012}},
{p: {make: 'Dyno', model: 'Truck', vin: 'VIN-00000027', year: 2015}},
{p: {make: 'Borealis', model: 'Van', vin: 'VIN-00000028', year: 2005}},
{p: {make: 'Dyno', model: 'Sedan', vin: 'VIN-00000029', year: 2023}}
] AS row
MERGE (n:`Vehicle` {vin: row.p.vin})
SET n += row.p
;

// 6 of type repairer
UNWIND [
{p: {name: 'Repairer 000', repairerId: 'RP-000'}},
{p: {name: 'Repairer 001', repairerId: 'RP-001'}},
{p: {name: 'Repairer 002', repairerId: 'RP-002'}},
{p: {name: 'Repairer 003', repairerId: 'RP-003'}},
{p: {name: 'Repairer 004', repairerId: 'RP-004'}},
{p: {name: 'Repairer 005', repairerId: 'RP-005'}}
] AS row
MERGE (n:`Repairer` {repairerId: row.p.repairerId})
SET n += row.p
;

// 40 of type address
UNWIND [
{p: {addressId: 'AD-00000', city: 'Northvale', line1: '1000 Example Lane'}},
{p: {addressId: 'AD-00001', city: 'Westbury', line1: '1001 Example Lane'}},
{p: {addressId: 'AD-00002', city: 'Eastmere', line1: '1002 Example Lane'}},
{p: {addressId: 'AD-00003', city: 'Eastmere', line1: '1003 Example Lane'}},
{p: {addressId: 'AD-00004', city: 'Southford', line1: '1004 Example Lane'}},
{p: {addressId: 'AD-00005', city: 'Westbury', line1: '1005 Example Lane'}},
{p: {addressId: 'AD-00006', city: 'Southford', line1: '1006 Example Lane'}},
{p: {addressId: 'AD-00007', city: 'Northvale', line1: '1007 Example Lane'}},
{p: {addressId: 'AD-00008', city: 'Southford', line1: '1008 Example Lane'}},
{p: {addressId: 'AD-00009', city: 'Northvale', line1: '1009 Example Lane'}},
{p: {addressId: 'AD-00010', city: 'Northvale', line1: '1010 Example Lane'}},
{p: {addressId: 'AD-00011', city: 'Westbury', line1: '1011 Example Lane'}},
{p: {addressId: 'AD-00012', city: 'Westbury', line1: '1012 Example Lane'}},
{p: {addressId: 'AD-00013', city: 'Northvale', line1: '1013 Example Lane'}},
{p: {addressId: 'AD-00014', city: 'Northvale', line1: '1014 Example Lane'}},
{p: {addressId: 'AD-00015', city: 'Southford', line1: '1015 Example Lane'}},
{p: {addressId: 'AD-00016', city: 'Southford', line1: '1016 Example Lane'}},
{p: {addressId: 'AD-00017', city: 'Eastmere', line1: '1017 Example Lane'}},
{p: {addressId: 'AD-00018', city: 'Southford', line1: '1018 Example Lane'}},
{p: {addressId: 'AD-00019', city: 'Southford', line1: '1019 Example Lane'}},
{p: {addressId: 'AD-00020', city: 'Westbury', line1: '1020 Example Lane'}},
{p: {addressId: 'AD-00021', city: 'Eastmere', line1: '1021 Example Lane'}},
{p: {addressId: 'AD-00022', city: 'Northvale', line1: '1022 Example Lane'}},
{p: {addressId: 'AD-00023', city: 'Northvale', line1: '1023 Example Lane'}},
{p: {addressId: 'AD-00024', city: 'Northvale', line1: '1024 Example Lane'}},
{p: {addressId: 'AD-00025', city: 'Southford', line1: '1025 Example Lane'}},
{p: {addressId: 'AD-00026', city: 'Northvale', line1: '1026 Example Lane'}},
{p: {addressId: 'AD-00027', city: 'Eastmere', line1: '1027 Example Lane'}},
{p: {addressId: 'AD-00028', city: 'Southford', line1: '1028 Example Lane'}},
{p: {addressId: 'AD-00029', city: 'Eastmere', line1: '1029 Example Lane'}},
{p: {addressId: 'AD-00030', city: 'Westbury', line1: '1030 Example Lane'}},
{p: {addressId: 'AD-00031', city: 'Northvale', line1: '1031 Example Lane'}},
{p: {addressId: 'AD-00032', city: 'Northvale', line1: '1032 Example Lane'}},
{p: {addressId: 'AD-00033', city: 'Eastmere', line1: '1033 Example Lane'}},
{p: {addressId: 'AD-00034', city: 'Westbury', line1: '1034 Example Lane'}},
{p: {addressId: 'AD-00035', city: 'Northvale', line1: '1035 Example Lane'}},
{p: {addressId: 'AD-00036', city: 'Eastmere', line1: '1036 Example Lane'}},
{p: {addressId: 'AD-00037', city: 'Westbury', line1: '1037 Example Lane'}},
{p: {addressId: 'AD-00038', city: 'Northvale', line1: '1038 Example Lane'}},
{p: {addressId: 'AD-00039', city: 'Northvale', line1: '1039 Example Lane'}}
] AS row
MERGE (n:`Address` {addressId: row.p.addressId})
SET n += row.p
;

// 40 of type phone
UNWIND [
{p: {isShared: true, number: '+1-555-000000', owner: 'Ivo Marsh'}},
{p: {isShared: false, number: '+1-555-000001', owner: 'Ada Dunn'}},
{p: {isShared: false, number: '+1-555-000002', owner: 'Pia Elm'}},
{p: {isShared: false, number: '+1-555-000003', owner: 'Pia Jett'}},
{p: {isShared: false, number: '+1-555-000004', owner: 'Jun Gale'}},
{p: {isShared: false, number: '+1-555-000005', owner: 'Faye Orr'}},
{p: {isShared: false, number: '+1-555-000006', owner: 'Bram Hale'}},
{p: {isShared: false, number: '+1-555-000007', owner: 'Jun Birch'}},
{p: {isShared: false, number: '+1-555-000008', owner: 'Ivo Dunn'}},
{p: {isShared: false, number: '+1-555-000009', owner: 'Hana Cedar'}},
{p: {isShared: false, number: '+1-555-000010', owner: 'Bram Nash'}},
{p: {isShared: false, number: '+1-555-000011', owner: 'Eli Dunn'}},
{p: {isShared: false, number: '+1-555-000012', owner: 'Eli Park'}},
{p: {isShared: false, number: '+1-555-000013', owner: 'Ada Jett'}},
{p: {isShared: false, number: '+1-555-000014', owner: 'Bram Hale'}},
{p: {isShared: false, number: '+1-555-000015', owner: 'Faye Marsh'}},
{p: {isShared: false, number: '+1-555-000016', owner: 'Faye Fenn'}},
{p: {isShared: false, number: '+1-555-000017', owner: 'Cleo Orr'}},
{p: {isShared: false, number: '+1-555-000018', owner: 'Hana Fenn'}},
{p: {isShared: false, number: '+1-555-000019', owner: 'Hana Birch'}},
{p: {isShared: false, number: '+1-555-000020', owner: 'Faye Marsh'}},
{p: {isShared: false, number: '+1-555-000021', owner: 'Nico Marsh'}},
{p: {isShared: false, number: '+1-555-000022', owner: 'Orla Cedar'}},
{p: {isShared: false, number: '+1-555-000023', owner: 'Kira Elm'}},
{p: {isShared: false, number: '+1-555-000024', owner: 'Jun Marsh'}},
{p: {isShared: false, number: '+1-555-000025', owner: 'Pia Birch'}},
{p: {isShared: false, number: '+1-555-000026', owner: 'Mara Orr'}},
{p: {isShared: false, number: '+1-555-000027', owner: 'Faye Jett'}},
{p: {isShared: false, number: '+1-555-000028', owner: 'Leo Gale'}},
{p: {isShared: false, number: '+1-555-000029', owner: 'Leo Elm'}},
{p: {isShared: false, number: '+1-555-000030', owner: 'Eli Ives'}},
{p: {isShared: false, number: '+1-555-000031', owner: 'Jun Dunn'}},
{p: {isShared: false, number: '+1-555-000032', owner: 'Kira Alder'}},
{p: {isShared: false, number: '+1-555-000033', owner: 'Hana Knox'}},
{p: {isShared: false, number: '+1-555-000034', owner: 'Eli Cedar'}},
{p: {isShared: false, number: '+1-555-000035', owner: 'Jun Orr'}},
{p: {isShared: false, number: '+1-555-000036', owner: 'Eli Lowe'}},
{p: {isShared: false, number: '+1-555-000037', owner: 'Leo Orr'}},
{p: {isShared: false, number: '+1-555-000038', owner: 'Mara Jett'}},
{p: {isShared: false, number: '+1-555-000039', owner: 'Dara Knox'}}
] AS row
MERGE (n:`Phone` {number: row.p.number})
SET n += row.p
;

// 60 of type UNDER_POLICY
UNWIND [
{f: 'CL-000000', t: 'PO-000010', p: {}},
{f: 'CL-000001', t: 'PO-000013', p: {}},
{f: 'CL-000002', t: 'PO-000038', p: {}},
{f: 'CL-000003', t: 'PO-000020', p: {}},
{f: 'CL-000004', t: 'PO-000015', p: {}},
{f: 'CL-000005', t: 'PO-000025', p: {}},
{f: 'CL-000006', t: 'PO-000010', p: {}},
{f: 'CL-000007', t: 'PO-000025', p: {}},
{f: 'CL-000008', t: 'PO-000009', p: {}},
{f: 'CL-000009', t: 'PO-000023', p: {}},
{f: 'CL-000010', t: 'PO-000036', p: {}},
{f: 'CL-000011', t: 'PO-000000', p: {}},
{f: 'CL-000012', t: 'PO-000026', p: {}},
{f: 'CL-000013', t: 'PO-000029', p: {}},
{f: 'CL-000014', t: 'PO-000032', p: {}},
{f: 'CL-000015', t: 'PO-000023', p: {}},
{f: 'CL-000016', t: 'PO-000038', p: {}},
{f: 'CL-000017', t: 'PO-000011', p: {}},
{f: 'CL-000018', t: 'PO-000030', p: {}},
{f: 'CL-000019', t: 'PO-000022', p: {}},
{f: 'CL-000020', t: 'PO-000036', p: {}},
{f: 'CL-000021', t: 'PO-000037', p: {}},
{f: 'CL-000022', t: 'PO-000016', p: {}},
{f: 'CL-000023', t: 'PO-000017', p: {}},
{f: 'CL-000024', t: 'PO-000035', p: {}},
{f: 'CL-000025', t: 'PO-000005', p: {}},
{f: 'CL-000026', t: 'PO-000020', p: {}},
{f: 'CL-000027', t: 'PO-000018', p: {}},
{f: 'CL-000028', t: 'PO-000031', p: {}},
{f: 'CL-000029', t: 'PO-000039', p: {}},
{f: 'CL-000030', t: 'PO-000027', p: {}},
{f: 'CL-000031', t: 'PO-000020', p: {}},
{f: 'CL-000032', t: 'PO-000030', p: {}},
{f: 'CL-000033', t: 'PO-000001', p: {}},
{f: 'CL-000034', t: 'PO-000017', p: {}},
{f: 'CL-000035', t: 'PO-000033', p: {}},
{f: 'CL-000036', t: 'PO-000025', p: {}},
{f: 'CL-000037', t: 'PO-000010', p: {}},
{f: 'CL-000038', t: 'PO-000033', p: {}},
{f: 'CL-000039', t: 'PO-000016', p: {}},
{f: 'CL-000040', t: 'PO-000024', p: {}},
{f: 'CL-000041', t: 'PO-000037', p: {}},
{f: 'CL-000042', t: 'PO-000001', p: {}},
{f: 'CL-000043', t: 'PO-000008', p: {}},
{f: 'CL-000044', t: 'PO-000004', p: {}},
{f: 'CL-000045', t: 'PO-000014', p: {}},
{f: 'CL-000046', t: 'PO-000003', p: {}},
{f: 'CL-000047', t: 'PO-000017', p: {}},
{f: 'CL-000048', t: 'PO-000023', p: {}},
{f: 'CL-000049', t: 'PO-000023', p: {}},
{f: 'CL-000050', t: 'PO-000000', p: {}},
{f: 'CL-000051', t: 'PO-000023', p: {}},
{f: 'CL-000052', t: 'PO-000039', p: {}},
{f: 'CL-000053', t: 'PO-000007', p: {}},
{f: 'CL-000054', t: 'PO-000028', p: {}},
{f: 'CL-000055', t: 'PO-000000', p: {}},
{f: 'CL-000056', t: 'PO-000019', p: {}},
{f: 'CL-000057', t: 'PO-000021', p: {}},
{f: 'CL-000058', t: 'PO-000009', p: {}},
{f: 'CL-000059', t: 'PO-000033', p: {}}
] AS row
MATCH (a:`Claim` {claimNumber: row.f})
MATCH (b:`Policy` {policyNumber: row.t})
MERGE (a)-[r:`UNDER_POLICY`]->(b)
SET r += row.p
;

// 60 of type FILED_BY
UNWIND [
{f: 'CL-000000', t: 'CT-00005', p: {channel: 'phone', eventId: 'FB-000000', sourceRecordId: 'SRC-FB-000000'}, s: {filedAt: 2793854}},
{f: 'CL-000001', t: 'CT-00033', p: {channel: 'online', eventId: 'FB-000001', sourceRecordId: 'SRC-FB-000001'}, s: {filedAt: 4778205}},
{f: 'CL-000002', t: 'CT-00002', p: {channel: 'agent', eventId: 'FB-000002', sourceRecordId: 'SRC-FB-000002'}, s: {filedAt: 4292705}},
{f: 'CL-000003', t: 'CT-00042', p: {channel: 'phone', eventId: 'FB-000003', sourceRecordId: 'SRC-FB-000003'}, s: {filedAt: 5077285}},
{f: 'CL-000004', t: 'CT-00013', p: {channel: 'online', eventId: 'FB-000004', sourceRecordId: 'SRC-FB-000004'}, s: {filedAt: 3905409}},
{f: 'CL-000005', t: 'CT-00010', p: {channel: 'agent', eventId: 'FB-000005', sourceRecordId: 'SRC-FB-000005'}, s: {filedAt: 311218}},
{f: 'CL-000006', t: 'CT-00048', p: {channel: 'phone', eventId: 'FB-000006', sourceRecordId: 'SRC-FB-000006'}, s: {filedAt: 830956}},
{f: 'CL-000007', t: 'CT-00023', p: {channel: 'online', eventId: 'FB-000007', sourceRecordId: 'SRC-FB-000007'}, s: {filedAt: 4407979}},
{f: 'CL-000008', t: 'CT-00000', p: {channel: 'agent', eventId: 'FB-000008', sourceRecordId: 'SRC-FB-000008'}, s: {filedAt: 4432735}},
{f: 'CL-000009', t: 'CT-00007', p: {channel: 'phone', eventId: 'FB-000009', sourceRecordId: 'SRC-FB-000009'}, s: {filedAt: 3738277}},
{f: 'CL-000010', t: 'CT-00038', p: {channel: 'online', eventId: 'FB-000010', sourceRecordId: 'SRC-FB-000010'}, s: {filedAt: 3266917}},
{f: 'CL-000011', t: 'CT-00000', p: {channel: 'agent', eventId: 'FB-000011', sourceRecordId: 'SRC-FB-000011'}, s: {filedAt: 1843465}},
{f: 'CL-000012', t: 'CT-00039', p: {channel: 'phone', eventId: 'FB-000012', sourceRecordId: 'SRC-FB-000012'}, s: {filedAt: 3299110}},
{f: 'CL-000013', t: 'CT-00020', p: {channel: 'online', eventId: 'FB-000013', sourceRecordId: 'SRC-FB-000013'}, s: {filedAt: 4930364}},
{f: 'CL-000014', t: 'CT-00036', p: {channel: 'agent', eventId: 'FB-000014', sourceRecordId: 'SRC-FB-000014'}, s: {filedAt: 3863138}},
{f: 'CL-000015', t: 'CT-00021', p: {channel: 'phone', eventId: 'FB-000015', sourceRecordId: 'SRC-FB-000015'}, s: {filedAt: 2181165}},
{f: 'CL-000016', t: 'CT-00045', p: {channel: 'online', eventId: 'FB-000016', sourceRecordId: 'SRC-FB-000016'}, s: {filedAt: 2781609}},
{f: 'CL-000017', t: 'CT-00023', p: {channel: 'agent', eventId: 'FB-000017', sourceRecordId: 'SRC-FB-000017'}, s: {filedAt: 1537525}},
{f: 'CL-000018', t: 'CT-00045', p: {channel: 'phone', eventId: 'FB-000018', sourceRecordId: 'SRC-FB-000018'}, s: {filedAt: 3140023}},
{f: 'CL-000019', t: 'CT-00026', p: {channel: 'online', eventId: 'FB-000019', sourceRecordId: 'SRC-FB-000019'}, s: {filedAt: 1615128}},
{f: 'CL-000020', t: 'CT-00023', p: {channel: 'agent', eventId: 'FB-000020', sourceRecordId: 'SRC-FB-000020'}, s: {filedAt: 2350082}},
{f: 'CL-000021', t: 'CT-00018', p: {channel: 'phone', eventId: 'FB-000021', sourceRecordId: 'SRC-FB-000021'}, s: {filedAt: 1719944}},
{f: 'CL-000022', t: 'CT-00027', p: {channel: 'online', eventId: 'FB-000022', sourceRecordId: 'SRC-FB-000022'}, s: {filedAt: 5123362}},
{f: 'CL-000023', t: 'CT-00010', p: {channel: 'agent', eventId: 'FB-000023', sourceRecordId: 'SRC-FB-000023'}, s: {filedAt: 3222631}},
{f: 'CL-000024', t: 'CT-00049', p: {channel: 'phone', eventId: 'FB-000024', sourceRecordId: 'SRC-FB-000024'}, s: {filedAt: 1958943}},
{f: 'CL-000025', t: 'CT-00049', p: {channel: 'online', eventId: 'FB-000025', sourceRecordId: 'SRC-FB-000025'}, s: {filedAt: 1756518}},
{f: 'CL-000026', t: 'CT-00021', p: {channel: 'agent', eventId: 'FB-000026', sourceRecordId: 'SRC-FB-000026'}, s: {filedAt: 3846433}},
{f: 'CL-000027', t: 'CT-00001', p: {channel: 'phone', eventId: 'FB-000027', sourceRecordId: 'SRC-FB-000027'}, s: {filedAt: 3602887}},
{f: 'CL-000028', t: 'CT-00040', p: {channel: 'online', eventId: 'FB-000028', sourceRecordId: 'SRC-FB-000028'}, s: {filedAt: 4387859}},
{f: 'CL-000029', t: 'CT-00049', p: {channel: 'agent', eventId: 'FB-000029', sourceRecordId: 'SRC-FB-000029'}, s: {filedAt: 2513557}},
{f: 'CL-000030', t: 'CT-00028', p: {channel: 'phone', eventId: 'FB-000030', sourceRecordId: 'SRC-FB-000030'}, s: {filedAt: 4812876}},
{f: 'CL-000031', t: 'CT-00017', p: {channel: 'online', eventId: 'FB-000031', sourceRecordId: 'SRC-FB-000031'}, s: {filedAt: 1230851}},
{f: 'CL-000032', t: 'CT-00031', p: {channel: 'agent', eventId: 'FB-000032', sourceRecordId: 'SRC-FB-000032'}, s: {filedAt: 1275324}},
{f: 'CL-000033', t: 'CT-00043', p: {channel: 'phone', eventId: 'FB-000033', sourceRecordId: 'SRC-FB-000033'}, s: {filedAt: 819292}},
{f: 'CL-000034', t: 'CT-00022', p: {channel: 'online', eventId: 'FB-000034', sourceRecordId: 'SRC-FB-000034'}, s: {filedAt: 2892278}},
{f: 'CL-000035', t: 'CT-00032', p: {channel: 'agent', eventId: 'FB-000035', sourceRecordId: 'SRC-FB-000035'}, s: {filedAt: 1861473}},
{f: 'CL-000036', t: 'CT-00003', p: {channel: 'phone', eventId: 'FB-000036', sourceRecordId: 'SRC-FB-000036'}, s: {filedAt: 3994644}},
{f: 'CL-000037', t: 'CT-00041', p: {channel: 'online', eventId: 'FB-000037', sourceRecordId: 'SRC-FB-000037'}, s: {filedAt: 3094420}},
{f: 'CL-000038', t: 'CT-00008', p: {channel: 'agent', eventId: 'FB-000038', sourceRecordId: 'SRC-FB-000038'}, s: {filedAt: 834417}},
{f: 'CL-000039', t: 'CT-00024', p: {channel: 'phone', eventId: 'FB-000039', sourceRecordId: 'SRC-FB-000039'}, s: {filedAt: 2178750}},
{f: 'CL-000040', t: 'CT-00012', p: {channel: 'online', eventId: 'FB-000040', sourceRecordId: 'SRC-FB-000040'}, s: {filedAt: 4859720}},
{f: 'CL-000041', t: 'CT-00018', p: {channel: 'agent', eventId: 'FB-000041', sourceRecordId: 'SRC-FB-000041'}, s: {filedAt: 953725}},
{f: 'CL-000042', t: 'CT-00011', p: {channel: 'phone', eventId: 'FB-000042', sourceRecordId: 'SRC-FB-000042'}, s: {filedAt: 719225}},
{f: 'CL-000043', t: 'CT-00012', p: {channel: 'online', eventId: 'FB-000043', sourceRecordId: 'SRC-FB-000043'}, s: {filedAt: 3529060}},
{f: 'CL-000044', t: 'CT-00045', p: {channel: 'agent', eventId: 'FB-000044', sourceRecordId: 'SRC-FB-000044'}, s: {filedAt: 2199101}},
{f: 'CL-000045', t: 'CT-00038', p: {channel: 'phone', eventId: 'FB-000045', sourceRecordId: 'SRC-FB-000045'}, s: {filedAt: 4118008}},
{f: 'CL-000046', t: 'CT-00010', p: {channel: 'online', eventId: 'FB-000046', sourceRecordId: 'SRC-FB-000046'}, s: {filedAt: 3518155}},
{f: 'CL-000047', t: 'CT-00008', p: {channel: 'agent', eventId: 'FB-000047', sourceRecordId: 'SRC-FB-000047'}, s: {filedAt: 3681491}},
{f: 'CL-000048', t: 'CT-00015', p: {channel: 'phone', eventId: 'FB-000048', sourceRecordId: 'SRC-FB-000048'}, s: {filedAt: 4761273}},
{f: 'CL-000049', t: 'CT-00040', p: {channel: 'online', eventId: 'FB-000049', sourceRecordId: 'SRC-FB-000049'}, s: {filedAt: 897125}},
{f: 'CL-000050', t: 'CT-00038', p: {channel: 'agent', eventId: 'FB-000050', sourceRecordId: 'SRC-FB-000050'}, s: {filedAt: 4204021}},
{f: 'CL-000051', t: 'CT-00029', p: {channel: 'phone', eventId: 'FB-000051', sourceRecordId: 'SRC-FB-000051'}, s: {filedAt: 4220719}},
{f: 'CL-000052', t: 'CT-00041', p: {channel: 'online', eventId: 'FB-000052', sourceRecordId: 'SRC-FB-000052'}, s: {filedAt: 4004948}},
{f: 'CL-000053', t: 'CT-00042', p: {channel: 'agent', eventId: 'FB-000053', sourceRecordId: 'SRC-FB-000053'}, s: {filedAt: 4024813}},
{f: 'CL-000054', t: 'CT-00031', p: {channel: 'phone', eventId: 'FB-000054', sourceRecordId: 'SRC-FB-000054'}, s: {filedAt: 5194266}},
{f: 'CL-000055', t: 'CT-00032', p: {channel: 'online', eventId: 'FB-000055', sourceRecordId: 'SRC-FB-000055'}, s: {filedAt: 767395}},
{f: 'CL-000056', t: 'CT-00032', p: {channel: 'agent', eventId: 'FB-000056', sourceRecordId: 'SRC-FB-000056'}, s: {filedAt: 3204462}},
{f: 'CL-000057', t: 'CT-00048', p: {channel: 'phone', eventId: 'FB-000057', sourceRecordId: 'SRC-FB-000057'}, s: {filedAt: 1505192}},
{f: 'CL-000058', t: 'CT-00044', p: {channel: 'online', eventId: 'FB-000058', sourceRecordId: 'SRC-FB-000058'}, s: {filedAt: 1592037}},
{f: 'CL-000059', t: 'CT-00019', p: {channel: 'agent', eventId: 'FB-000059', sourceRecordId: 'SRC-FB-000059'}, s: {filedAt: 1684080}}
] AS row
MATCH (a:`Claim` {claimNumber: row.f})
MATCH (b:`Claimant` {claimantId: row.t})
MERGE (a)-[r:`FILED_BY` {eventId: row.p.eventId}]->(b)
SET r += row.p
SET r.filedAt = CASE WHEN row.s.filedAt IS NULL THEN r.filedAt ELSE $now - duration({seconds: row.s.filedAt}) END
;

// 30 of type INVOLVES_VEHICLE
UNWIND [
{f: 'CL-000003', t: 'VIN-00000009', p: {}},
{f: 'CL-000005', t: 'VIN-00000019', p: {}},
{f: 'CL-000006', t: 'VIN-00000002', p: {}},
{f: 'CL-000007', t: 'VIN-00000012', p: {}},
{f: 'CL-000009', t: 'VIN-00000006', p: {}},
{f: 'CL-000010', t: 'VIN-00000022', p: {}},
{f: 'CL-000012', t: 'VIN-00000009', p: {}},
{f: 'CL-000014', t: 'VIN-00000002', p: {}},
{f: 'CL-000017', t: 'VIN-00000008', p: {}},
{f: 'CL-000018', t: 'VIN-00000020', p: {}},
{f: 'CL-000024', t: 'VIN-00000005', p: {}},
{f: 'CL-000025', t: 'VIN-00000000', p: {}},
{f: 'CL-000027', t: 'VIN-00000011', p: {}},
{f: 'CL-000028', t: 'VIN-00000009', p: {}},
{f: 'CL-000029', t: 'VIN-00000014', p: {}},
{f: 'CL-000030', t: 'VIN-00000015', p: {}},
{f: 'CL-000032', t: 'VIN-00000019', p: {}},
{f: 'CL-000034', t: 'VIN-00000028', p: {}},
{f: 'CL-000036', t: 'VIN-00000011', p: {}},
{f: 'CL-000037', t: 'VIN-00000021', p: {}},
{f: 'CL-000038', t: 'VIN-00000010', p: {}},
{f: 'CL-000039', t: 'VIN-00000017', p: {}},
{f: 'CL-000041', t: 'VIN-00000014', p: {}},
{f: 'CL-000042', t: 'VIN-00000003', p: {}},
{f: 'CL-000045', t: 'VIN-00000008', p: {}},
{f: 'CL-000047', t: 'VIN-00000013', p: {}},
{f: 'CL-000049', t: 'VIN-00000004', p: {}},
{f: 'CL-000050', t: 'VIN-00000029', p: {}},
{f: 'CL-000054', t: 'VIN-00000007', p: {}},
{f: 'CL-000056', t: 'VIN-00000020', p: {}}
] AS row
MATCH (a:`Claim` {claimNumber: row.f})
MATCH (b:`Vehicle` {vin: row.t})
MERGE (a)-[r:`INVOLVES_VEHICLE`]->(b)
SET r += row.p
;

// 60 of type REPAIRED_BY
UNWIND [
{f: 'CL-000000', t: 'RP-000', p: {}},
{f: 'CL-000001', t: 'RP-003', p: {}},
{f: 'CL-000002', t: 'RP-004', p: {}},
{f: 'CL-000003', t: 'RP-005', p: {}},
{f: 'CL-000004', t: 'RP-000', p: {}},
{f: 'CL-000005', t: 'RP-003', p: {}},
{f: 'CL-000006', t: 'RP-002', p: {}},
{f: 'CL-000007', t: 'RP-001', p: {}},
{f: 'CL-000008', t: 'RP-004', p: {}},
{f: 'CL-000009', t: 'RP-005', p: {}},
{f: 'CL-000010', t: 'RP-005', p: {}},
{f: 'CL-000011', t: 'RP-000', p: {}},
{f: 'CL-000012', t: 'RP-001', p: {}},
{f: 'CL-000013', t: 'RP-003', p: {}},
{f: 'CL-000014', t: 'RP-004', p: {}},
{f: 'CL-000015', t: 'RP-004', p: {}},
{f: 'CL-000016', t: 'RP-004', p: {}},
{f: 'CL-000017', t: 'RP-004', p: {}},
{f: 'CL-000018', t: 'RP-003', p: {}},
{f: 'CL-000019', t: 'RP-002', p: {}},
{f: 'CL-000020', t: 'RP-000', p: {}},
{f: 'CL-000021', t: 'RP-004', p: {}},
{f: 'CL-000022', t: 'RP-002', p: {}},
{f: 'CL-000023', t: 'RP-001', p: {}},
{f: 'CL-000024', t: 'RP-004', p: {}},
{f: 'CL-000025', t: 'RP-002', p: {}},
{f: 'CL-000026', t: 'RP-004', p: {}},
{f: 'CL-000027', t: 'RP-000', p: {}},
{f: 'CL-000028', t: 'RP-002', p: {}},
{f: 'CL-000029', t: 'RP-002', p: {}},
{f: 'CL-000030', t: 'RP-004', p: {}},
{f: 'CL-000031', t: 'RP-002', p: {}},
{f: 'CL-000032', t: 'RP-003', p: {}},
{f: 'CL-000033', t: 'RP-002', p: {}},
{f: 'CL-000034', t: 'RP-002', p: {}},
{f: 'CL-000035', t: 'RP-004', p: {}},
{f: 'CL-000036', t: 'RP-005', p: {}},
{f: 'CL-000037', t: 'RP-004', p: {}},
{f: 'CL-000038', t: 'RP-001', p: {}},
{f: 'CL-000039', t: 'RP-002', p: {}},
{f: 'CL-000040', t: 'RP-003', p: {}},
{f: 'CL-000041', t: 'RP-005', p: {}},
{f: 'CL-000042', t: 'RP-005', p: {}},
{f: 'CL-000043', t: 'RP-004', p: {}},
{f: 'CL-000044', t: 'RP-000', p: {}},
{f: 'CL-000045', t: 'RP-000', p: {}},
{f: 'CL-000046', t: 'RP-003', p: {}},
{f: 'CL-000047', t: 'RP-001', p: {}},
{f: 'CL-000048', t: 'RP-001', p: {}},
{f: 'CL-000049', t: 'RP-004', p: {}},
{f: 'CL-000050', t: 'RP-000', p: {}},
{f: 'CL-000051', t: 'RP-002', p: {}},
{f: 'CL-000052', t: 'RP-000', p: {}},
{f: 'CL-000053', t: 'RP-003', p: {}},
{f: 'CL-000054', t: 'RP-004', p: {}},
{f: 'CL-000055', t: 'RP-000', p: {}},
{f: 'CL-000056', t: 'RP-001', p: {}},
{f: 'CL-000057', t: 'RP-000', p: {}},
{f: 'CL-000058', t: 'RP-001', p: {}},
{f: 'CL-000059', t: 'RP-002', p: {}}
] AS row
MATCH (a:`Claim` {claimNumber: row.f})
MATCH (b:`Repairer` {repairerId: row.t})
MERGE (a)-[r:`REPAIRED_BY`]->(b)
SET r += row.p
;

// 50 of type LIVES_AT
UNWIND [
{f: 'CT-00022', t: 'AD-00037', p: {}},
{f: 'CT-00023', t: 'AD-00033', p: {}},
{f: 'CT-00024', t: 'AD-00036', p: {}},
{f: 'CT-00025', t: 'AD-00037', p: {}},
{f: 'CT-00026', t: 'AD-00035', p: {}},
{f: 'CT-00027', t: 'AD-00038', p: {}},
{f: 'CT-00028', t: 'AD-00030', p: {}},
{f: 'CT-00029', t: 'AD-00030', p: {}},
{f: 'CT-00030', t: 'AD-00033', p: {}},
{f: 'CT-00031', t: 'AD-00031', p: {}},
{f: 'CT-00032', t: 'AD-00032', p: {}},
{f: 'CT-00033', t: 'AD-00036', p: {}},
{f: 'CT-00034', t: 'AD-00035', p: {}},
{f: 'CT-00035', t: 'AD-00036', p: {}},
{f: 'CT-00036', t: 'AD-00033', p: {}},
{f: 'CT-00037', t: 'AD-00034', p: {}},
{f: 'CT-00038', t: 'AD-00033', p: {}},
{f: 'CT-00039', t: 'AD-00039', p: {}},
{f: 'CT-00040', t: 'AD-00033', p: {}},
{f: 'CT-00041', t: 'AD-00038', p: {}},
{f: 'CT-00042', t: 'AD-00034', p: {}},
{f: 'CT-00043', t: 'AD-00032', p: {}},
{f: 'CT-00044', t: 'AD-00034', p: {}},
{f: 'CT-00045', t: 'AD-00038', p: {}},
{f: 'CT-00046', t: 'AD-00036', p: {}},
{f: 'CT-00047', t: 'AD-00033', p: {}},
{f: 'CT-00048', t: 'AD-00033', p: {}},
{f: 'CT-00049', t: 'AD-00035', p: {}},
{f: 'CT-00010', t: 'AD-00020', p: {}},
{f: 'CT-00011', t: 'AD-00020', p: {}},
{f: 'CT-00012', t: 'AD-00020', p: {}},
{f: 'CT-00013', t: 'AD-00020', p: {}},
{f: 'CT-00014', t: 'AD-00021', p: {}},
{f: 'CT-00015', t: 'AD-00021', p: {}},
{f: 'CT-00016', t: 'AD-00021', p: {}},
{f: 'CT-00017', t: 'AD-00021', p: {}},
{f: 'CT-00018', t: 'AD-00022', p: {}},
{f: 'CT-00019', t: 'AD-00022', p: {}},
{f: 'CT-00020', t: 'AD-00022', p: {}},
{f: 'CT-00021', t: 'AD-00022', p: {}},
{f: 'CT-00000', t: 'AD-00038', p: {}},
{f: 'CT-00001', t: 'AD-00036', p: {}},
{f: 'CT-00002', t: 'AD-00036', p: {}},
{f: 'CT-00003', t: 'AD-00032', p: {}},
{f: 'CT-00004', t: 'AD-00037', p: {}},
{f: 'CT-00005', t: 'AD-00037', p: {}},
{f: 'CT-00006', t: 'AD-00034', p: {}},
{f: 'CT-00007', t: 'AD-00037', p: {}},
{f: 'CT-00008', t: 'AD-00033', p: {}},
{f: 'CT-00009', t: 'AD-00039', p: {}}
] AS row
MATCH (a:`Claimant` {claimantId: row.f})
MATCH (b:`Address` {addressId: row.t})
MERGE (a)-[r:`LIVES_AT`]->(b)
SET r += row.p
;

// 58 of type REACHED_AT
UNWIND [
{f: 'CT-00000', t: '+1-555-000014', p: {}},
{f: 'CT-00001', t: '+1-555-000017', p: {}},
{f: 'CT-00002', t: '+1-555-000020', p: {}},
{f: 'CT-00003', t: '+1-555-000019', p: {}},
{f: 'CT-00004', t: '+1-555-000024', p: {}},
{f: 'CT-00005', t: '+1-555-000027', p: {}},
{f: 'CT-00006', t: '+1-555-000027', p: {}},
{f: 'CT-00007', t: '+1-555-000031', p: {}},
{f: 'CT-00008', t: '+1-555-000025', p: {}},
{f: 'CT-00009', t: '+1-555-000032', p: {}},
{f: 'CT-00010', t: '+1-555-000015', p: {}},
{f: 'CT-00011', t: '+1-555-000016', p: {}},
{f: 'CT-00012', t: '+1-555-000033', p: {}},
{f: 'CT-00013', t: '+1-555-000016', p: {}},
{f: 'CT-00014', t: '+1-555-000036', p: {}},
{f: 'CT-00015', t: '+1-555-000029', p: {}},
{f: 'CT-00016', t: '+1-555-000022', p: {}},
{f: 'CT-00017', t: '+1-555-000018', p: {}},
{f: 'CT-00018', t: '+1-555-000026', p: {}},
{f: 'CT-00019', t: '+1-555-000017', p: {}},
{f: 'CT-00020', t: '+1-555-000000', p: {}},
{f: 'CT-00021', t: '+1-555-000000', p: {}},
{f: 'CT-00022', t: '+1-555-000000', p: {}},
{f: 'CT-00023', t: '+1-555-000000', p: {}},
{f: 'CT-00024', t: '+1-555-000000', p: {}},
{f: 'CT-00025', t: '+1-555-000000', p: {}},
{f: 'CT-00026', t: '+1-555-000000', p: {}},
{f: 'CT-00027', t: '+1-555-000000', p: {}},
{f: 'CT-00028', t: '+1-555-000000', p: {}},
{f: 'CT-00029', t: '+1-555-000000', p: {}},
{f: 'CT-00030', t: '+1-555-000000', p: {}},
{f: 'CT-00031', t: '+1-555-000000', p: {}},
{f: 'CT-00032', t: '+1-555-000000', p: {}},
{f: 'CT-00033', t: '+1-555-000000', p: {}},
{f: 'CT-00034', t: '+1-555-000000', p: {}},
{f: 'CT-00035', t: '+1-555-000000', p: {}},
{f: 'CT-00036', t: '+1-555-000000', p: {}},
{f: 'CT-00037', t: '+1-555-000000', p: {}},
{f: 'CT-00038', t: '+1-555-000000', p: {}},
{f: 'CT-00039', t: '+1-555-000000', p: {}},
{f: 'CT-00040', t: '+1-555-000000', p: {}},
{f: 'CT-00041', t: '+1-555-000000', p: {}},
{f: 'CT-00042', t: '+1-555-000000', p: {}},
{f: 'CT-00043', t: '+1-555-000000', p: {}},
{f: 'CT-00044', t: '+1-555-000000', p: {}},
{f: 'CT-00045', t: '+1-555-000000', p: {}},
{f: 'CT-00046', t: '+1-555-000000', p: {}},
{f: 'CT-00047', t: '+1-555-000000', p: {}},
{f: 'CT-00048', t: '+1-555-000000', p: {}},
{f: 'CT-00049', t: '+1-555-000000', p: {}},
{f: 'CT-00010', t: '+1-555-000005', p: {}},
{f: 'CT-00011', t: '+1-555-000005', p: {}},
{f: 'CT-00012', t: '+1-555-000005', p: {}},
{f: 'CT-00013', t: '+1-555-000005', p: {}},
{f: 'CT-00014', t: '+1-555-000006', p: {}},
{f: 'CT-00015', t: '+1-555-000006', p: {}},
{f: 'CT-00016', t: '+1-555-000006', p: {}},
{f: 'CT-00017', t: '+1-555-000006', p: {}}
] AS row
MATCH (a:`Claimant` {claimantId: row.f})
MATCH (b:`Phone` {number: row.t})
MERGE (a)-[r:`REACHED_AT`]->(b)
SET r += row.p
;
```

### `config/neburyx.yaml` for the insurance-claims pack

Save as `neburyx.yaml` in the `config` sub-folder of the Compose folder, in place of the sample. **Change nothing.** It reaches the throwaway Neo4j at `bolt://demo-insurance-graph:7687`, which is why step 2 names the container `demo-insurance-graph`.

```yaml
sources:
  - id: insurance-demo
    uri: "bolt://demo-insurance-graph:7687"
    database: neo4j
    auth: { kind: basic, username_env: DEMO_NEO4J_USER, password_env: DEMO_NEO4J_PASSWORD }
    synthetic: true
    vocabulary: { case_ref: "Claim no." }

    entities:
      - type: claim
        label: Claim
        description: "A request to the insurer for payment after a loss, with a date and a status."
        stable_id: claimNumber
        title: "Claim {claimNumber}"
        search: [claimNumber]
        filterable: [status, lossType]
        link: "https://records.example.test/claims/{claimNumber}"
        display: { icon: folder, key_properties: [lossType, status, filedOn], state_property: status }
      - type: policy
        label: Policy
        description: "The insurance contract under which a claim is made."
        stable_id: policyNumber
        title: "Policy {policyNumber}"
        search: [policyNumber]
        filterable: [cover]
        display: { icon: shield, key_properties: [cover, startedOn] }
      - type: claimant
        label: Claimant
        description: "A person who makes a claim."
        stable_id: claimantId
        analysis_role: actor
        title: "{fullName}"
        search: [claimantId, fullName]
        pii: [{ property: fullName, class: name }, { property: dateOfBirth, class: date }]
        screening: { names: [fullName] }
        display: { icon: person }
      - type: vehicle
        label: Vehicle
        description: "A vehicle that is named in a claim."
        stable_id: vin
        search: [vin]
        filterable: [make]
        display: { icon: car, key_properties: [make, model, year] }
      - type: repairer
        label: Repairer
        description: "A business that repairs vehicles."
        stable_id: repairerId
        title: "{name}"
        search: [repairerId, name]
        display: { icon: wrench }
      - type: address
        label: Address
        description: "A street address recorded for a person."
        stable_id: addressId
        analysis_role: identifier
        identifier_value_property: line1
        search: [addressId, line1]
        display: { icon: house, key_properties: [line1, city] }
      - type: phone
        label: Phone
        description: "A phone number recorded for a person."
        stable_id: number
        analysis_role: identifier
        screening: { identifiers: [{ property: number, kind: phone }] }
        search: [number]
        pii: [{ property: owner, class: name }]
        display: { icon: telephone }

    relationships:
      - type: UNDER_POLICY
        from: claim
        to: policy
        description: "The claim is made under the policy."
      - type: FILED_BY
        from: claim
        to: claimant
        description: "The claim was filed by the claimant."
        stable_id: eventId
        observed_at: filedAt
        evidence: [sourceRecordId]
        filterable: [channel]
        evidence_link: "https://records.example.test/events/{sourceRecordId}"
      - type: INVOLVES_VEHICLE
        from: claim
        to: vehicle
        description: "The claim names the vehicle."
      - type: REPAIRED_BY
        from: claim
        to: repairer
        description: "The vehicle was repaired by the repairer."
      - type: LIVES_AT
        from: claimant
        to: address
        description: "The claimant has the address recorded."
      - type: REACHED_AT
        from: claimant
        to: phone
        description: "The claimant has the phone number recorded."

    derived:
      - id: shared-phone
        from: claimant
        to: claimant
        via: [REACHED_AT, phone, REACHED_AT]
        rule_version: 1
        stop_list_property: isShared

    patterns:
      - id: shared-addresses
        name: "Shared addresses"
        template: shared-attribute
        bind: { anchor: claimant, attribute: address, via: LIVES_AT }
        labels: { anchor: "Starting claimant", limit: "Max matching claimants" }
      - id: claimant-claims
        name: "Claims by claimant"
        template: linked-entities
        bind: { anchor: claimant, target: claim, via: FILED_BY }
        labels: { anchor: "Starting claimant", limit: "Max claims" }
    style_rules:
      - id: claim-under-review
        label: Claim under review
        applies_to: claim
        when: { property: status, op: eq, value: review }
        effect: { badge: amber }
      - id: denied-claim
        label: Denied claim
        applies_to: claim
        when: { property: status, op: eq, value: denied }
        effect: { color: red }
```

