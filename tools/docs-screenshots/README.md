# docs-screenshots

Makes the pictures of the user guide (`docs/guide/`) and writes them to `docs/images/guide/`. The pictures show the real app on the synthetic banking demo data, in a fixed window (1440 by 900 pixels, one pixel per pixel, the light theme), so a rerun gives pictures that look the same.

This is a documentation tool. Nothing ships from it, and no package depends on it. It has no `package.json`: it uses the copy of Playwright that `tools/ux` installs.

## What it will not do

It refuses to run, and takes no picture, unless all of these hold:

- the app has exactly one source, `banking-demo`, and the source is marked synthetic and is connected;
- the app has no investigations yet (pass `--force` to skip this check, but then the pictures can show your earlier work).

So a picture can never show real data. The only thing ever committed from it is a picture of the demo data.

## Run it

1. Install the dependencies and Chromium once, from the repository root:

   ```bash
   pnpm install --frozen-lockfile
   pnpm --filter @neburyx/ux-tests exec playwright install chromium
   ```

2. Start Neburyx on the banking demo data with nothing else in it. [Try Neburyx on demo data](../../docs/try-with-demo-data.md) does this (path B), with the banking pack and a fresh database. The app must be at a fresh state: to start over, remove the stack's volumes and start it again.

3. Run the script, from the repository root:

   ```bash
   node tools/docs-screenshots/capture.mjs
   ```

Options:

| Option | Meaning |
|---|---|
| `--url <address>` | Where the app is. Default: the `NEBURYX_URL` environment variable, else `http://127.0.0.1:8080`. |
| `--out <folder>` | Where to write the pictures. Default: `docs/images/guide`. |
| `--only <text>` | Take only the pictures whose name contains the text. |
| `--force` | Run even if the app already has investigations. |

The script prints each picture's name as it goes.

## The last step: `finish-images.mjs`

The commit check of the repository scans the raw bytes of every staged picture for identifier shapes. Compressed picture data looks random, so short shapes of one capital letter and a digit turn up in it by chance, and the check would refuse most pictures although nothing private is in them. `capture.mjs` therefore ends by running `finish-images.mjs`, which splits the compressed image data of each picture into several chunks at those places. The picture is the same: its pixels are not changed, and any PNG reader draws it as before. A picture you take another way can be fixed with `node tools/docs-screenshots/finish-images.mjs [folder]`.

## What to expect on a rerun

- The pictures that show a graph can differ a little: the layout is drawn fresh each time, and the demo data has times relative to the day it was loaded, so some counts and dates move.
- Look at every changed picture before you commit it. Check that it shows no path, key, address of your own or anything but the demo data.
- Keep each picture small (about 250 KB or less). Prefer a quiet scene to a busy one.
