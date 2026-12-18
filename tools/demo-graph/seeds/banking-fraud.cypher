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
