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
