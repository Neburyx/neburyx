#!/usr/bin/env node
// Makes the screenshots of the user guide (docs/guide/) from a running Neburyx on the synthetic banking demo data.
// Read tools/docs-screenshots/README.md first: it says how to start the demo, and what the script refuses to do.
import { createRequire } from 'node:module';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { finish } from './finish-images.mjs';

// Playwright is installed for tools/ux; this script uses that copy and adds no dependency of its own.
const require = createRequire(new URL('../ux/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
};

const BASE = (option('--url', process.env.NEBURYX_URL ?? 'http://127.0.0.1:8080')).replace(/\/$/, '');
const OUT = resolve(option('--out', join(here, '..', '..', 'docs', 'images', 'guide')));
const ONLY = option('--only', undefined);

/** The size and scale every picture is taken at. */
const VIEWPORT = { width: 1440, height: 900 };

const say = (text) => process.stdout.write(`${text}\n`);

/** Refuses to run against anything but the synthetic banking demo, so a picture can never hold real data. */
async function checkDemo() {
  const response = await fetch(`${BASE}/v1/sources`);
  if (!response.ok) throw new Error(`${BASE}/v1/sources answered ${response.status}: is Neburyx running there?`);
  const { items } = await response.json();
  if (items.length !== 1 || items[0].id !== 'banking-demo' || items[0].synthetic !== true) {
    throw new Error('The app must have exactly one source, banking-demo, marked synthetic. Nothing was captured.');
  }
  if (items[0].state !== 'connected') throw new Error(`banking-demo is ${items[0].state}, not connected. Nothing was captured.`);
  const list = await (await fetch(`${BASE}/v1/investigations`)).json();
  if (list.items.length > 0 && !flag('--force')) {
    throw new Error(
      `The app already holds ${list.items.length} investigation(s). The pictures of the first run and of the Investigations page assume a fresh demo: see tools/docs-screenshots/README.md, or pass --force to take them anyway.`,
    );
  }
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, colorScheme: 'light' });
const page = await context.newPage();
page.setDefaultTimeout(20_000);
mkdirSync(OUT, { recursive: true });

const settle = (ms = 900) => page.waitForTimeout(ms);

async function shot(name, clip) {
  if (ONLY !== undefined && !name.includes(ONLY)) return;
  await settle(500);
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: 'disabled', ...(clip === undefined ? {} : { clip }) });
  say(`  ${name}.png`);
}

/** The point on the canvas where a lone starting entity sits. */
const CENTER = [748, 474];

async function search(text) {
  await page.goto(`${BASE}/search`);
  await settle(1200);
  await page.locator('input').first().fill(text);
  await page.keyboard.press('Enter');
  await page.getByText('Open in graph').first().waitFor();
  await settle(600);
}

/** Searches and waits for the result line, whatever the groups are. */
async function searchOnly(text) {
  await page.goto(`${BASE}/search`);
  await settle(1200);
  await page.locator('input').first().fill(text);
  await page.keyboard.press('Enter');
  await page.getByText(/exact match/).first().waitFor();
  await settle(800);
}

async function openInGraph(text) {
  await search(text);
  await page.getByText('Open in graph').first().click();
  await page.getByRole('button', { name: 'Fit to view' }).waitFor();
  await settle(2500);
}

async function expandSelected() {
  await page.mouse.click(...CENTER);
  await settle(500);
  await page.keyboard.press('e');
  await settle(4500);
}

async function fit() {
  await page.getByRole('button', { name: 'Fit to view' }).click();
  await settle(1500);
}

/** Clicks an empty part of the canvas, which clears the selection. */
async function clearSelection() {
  await page.mouse.click(1000, 820);
  await settle(400);
}

async function tool(name) {
  await page.getByRole('button', { name, exact: true }).click();
  await settle(900);
}

async function main() {
  await checkDemo();
  say(`Capturing from ${BASE} into ${OUT}`);

  // Home on a fresh demo: the first-run page.
  await page.goto(`${BASE}/`);
  await settle(2500);
  await shot('home-first-run');

  // Search, exact ID.
  await search('AC-0000050');
  await shot('search-results');

  // A name matches by its beginning; an evidence record has its own group.
  await searchOnly('Orla');
  await shot('search-starts-with');
  await searchOnly('SRC-UD-0000060');
  await shot('search-evidence-record');
  await search('AC-0000050');

  // A lone starting entity, selected.
  await page.getByText('Open in graph').first().click();
  await page.getByRole('button', { name: 'Fit to view' }).waitFor();
  await settle(2500);
  await page.mouse.click(...CENTER);
  await settle(800);
  await shot('graph-start');

  // Expanded one step, the account selected so that the inspector shows its counts.
  await page.keyboard.press('e');
  await settle(4500);
  await fit();
  await page.mouse.click(748, 476);
  await settle(800);
  await shot('graph-expanded');

  // The legend: what the colours, badges and line styles mean.
  await page.keyboard.press('l');
  await settle(900);
  await shot('legend');
  await page.keyboard.press('l');
  await settle(500);

  // The menu of one entity.
  await page.mouse.click(747, 476, { button: 'right' });
  await settle(700);
  await shot('context-menu');
  await page.keyboard.press('Escape');

  // Why a relationship is there.
  await clearSelection();
  await page.mouse.click(930, 462, { button: 'right' });
  await settle(700);
  await page.getByRole('menuitem', { name: 'Why is this relationship here?' }).click();
  await settle(2500);
  await shot('relationship-evidence');

  // The rule-derived links of the account: a group that shares a device.
  await page.getByRole('button', { name: 'Close' }).first().click().catch(() => undefined);
  await page.keyboard.press('Escape');
  await clearSelection();
  await page.mouse.click(...CENTER);
  await settle(600);
  await page.getByText('Show', { exact: true }).first().click();
  await settle(3500);
  await fit();
  await shot('derived-links');

  // A hub: counted, not loaded; the expansion panel.
  await openInGraph('DV-000000');
  await page.mouse.click(...CENTER);
  await settle(600);
  await page.mouse.click(...CENTER, { button: 'right' });
  await settle(600);
  await page.getByRole('menuitem', { name: 'Expand with filters…' }).click();
  await settle(1500);
  await shot('hub-expand-with-filters');
  await page.getByRole('button', { name: /Load 25 per type/ }).click();
  await settle(4500);
  await page.keyboard.press('Escape');
  await page.mouse.click(1000, 840);
  await fit();
  await shot('hub-first-page');

  // A group of accounts that share a device, and Look for me on it.
  await openInGraph('DV-000010');
  await expandSelected();
  await clearSelection();
  await fit();
  await shot('shared-device-group');

  // The filters panel and the table, on the small group.
  await tool('Filters');
  await shot('filters-panel');
  await tool('Filters');

  // The table of what is loaded.
  await page.getByRole('button', { name: /^Table · / }).click();
  await settle(1200);
  await page.mouse.move(1300, 700);
  await settle(600);
  await shot('table-panel');
  await page.getByRole('button', { name: /^Table · / }).click();
  await settle(600);

  // Look for me on the same group.
  await page.getByRole('button', { name: 'Look for me' }).click();
  await settle(900);
  await shot('look-for-me-plan');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByText('Finished').first().waitFor({ timeout: 60_000 });
  await settle(1500);
  await shot('look-for-me-leads');

  // Bounded path search between two accounts.
  await openInGraph('AC-0000050');
  await tool('Paths');
  const boxes = page.getByPlaceholder('Search the source');
  await boxes.nth(0).fill('AC-0000050');
  await settle(1500);
  await page.getByRole('option').first().click();
  await settle(500);
  await boxes.last().fill('AC-0000052');
  await settle(1500);
  await page.getByRole('option').first().click();
  await settle(500);
  await page.getByRole('button', { name: 'Find paths' }).click();
  await settle(4000);
  await shot('find-paths');

  // A built-in pattern that finds the loop of transfers.
  await openInGraph('AC-0000040');
  await tool('Patterns');
  await shot('patterns-panel');
  await page.getByRole('button', { name: 'Run' }).nth(2).click();
  await settle(1500);
  await page.getByRole('button', { name: 'Run pattern' }).click();
  await page.getByText('Matches · showing').waitFor();
  await settle(1500);
  await shot('pattern-cycles-result');

  // Save, and the Investigations page.
  await openInGraph('AC-0000050');
  await expandSelected();
  await clearSelection();
  await fit();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await settle(1000);
  await shot('save-dialog');
  await page.getByRole('button', { name: 'Save investigation' }).click();
  await settle(2500);
  await shot('saved-header', { x: 56, y: 0, width: 1384, height: 48 });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await settle(1000);
  await shot('export-dialog');
  await page.keyboard.press('Escape');

  // The Assistant without a provider key: the button can be clicked and the panel says why it cannot answer.
  await settle(600);
  await page.getByRole('button', { name: 'Assistant' }).click({ force: true });
  await settle(1500);
  await shot('assistant-not-available');
  await page.getByRole('button', { name: 'Close' }).first().click().catch(() => undefined);

  await page.goto(`${BASE}/investigations`);
  await settle(2000);
  await shot('investigations-page');

  // Home once an investigation exists, then the Help menu and the tour. The tour may start by itself on the first visit; this run starts it from the Help menu, so it ends it first.
  await page.goto(`${BASE}/`);
  await settle(2500);
  const skip = page.getByRole('button', { name: 'Skip tour' });
  if (await skip.isVisible()) {
    await skip.click();
    await settle(600);
  }
  await shot('home-with-investigations');
  await page.getByText('Help', { exact: true }).first().click();
  await settle(800);
  await shot('help-menu');
  await page.getByText('Take the tour').click();
  await settle(1000);
  await shot('tour-first-step');
  await page.getByRole('button', { name: 'Next' }).click();
  await settle(1000);
  await page.getByRole('link', { name: /^Account AC-0000050/ }).first().click();
  await page.getByRole('button', { name: 'Fit to view' }).waitFor();
  await settle(3000);
  await shot('tour-second-step');
  await page.getByRole('button', { name: 'Skip tour' }).click();
  await settle(600);

  // The list of keys, opened on the canvas, where it holds the most.
  await page.mouse.click(1000, 840);
  await page.keyboard.press('Meta+/');
  await settle(900);
  await shot('keyboard-shortcuts');
  await page.keyboard.press('Escape');

  for (const [name, path] of [
    ['sources-page', '/sources'],
    ['patterns-page', '/patterns'],
  ]) {
    await page.goto(`${BASE}${path}`);
    await settle(2000);
    await shot(name);
  }
}

/** Re-chunks the pictures so the commit check's raw byte scan finds no identifier shape in compressed data (see finish-images.mjs). */
function finishPictures() {
  for (const name of readdirSync(OUT).filter((file) => file.endsWith('.png'))) finish(join(OUT, name));
}

try {
  await main();
  finishPictures();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
