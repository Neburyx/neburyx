// Makes data/common-passwords.txt from the pinned source list, after `pnpm build`:
//   pnpm --filter @neburyx/ee-auth build:common-passwords <path to the downloaded source file>
// Source: SecLists, Passwords/Common-Credentials/100k-most-used-passwords-NCSC.txt, revision
// 91d72945791b7f544a88b0a2a96f702fcc9abe79. See NOTICE for its terms. The filter is src/password/common-list.ts.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { shippedEntries } from '../dist/password/common-list.js';

const SOURCE_SHA256 = 'c2e5696882c603b76bb67a47ee970897e5a76fc4c3f5547abe3d0ca340c576e0';

const [source] = process.argv.slice(2);
if (source === undefined) throw new Error('give the path of the source list');
const bytes = readFileSync(resolve(process.env.INIT_CWD ?? '.', source));
if (createHash('sha256').update(bytes).digest('hex') !== SOURCE_SHA256) throw new Error('the file is not the pinned source list');
const entries = shippedEntries(bytes.toString('utf8'));
writeFileSync(new URL('../data/common-passwords.txt', import.meta.url), entries.map((entry) => `${entry}\n`).join(''));
console.log(`${entries.length} entries written`);
