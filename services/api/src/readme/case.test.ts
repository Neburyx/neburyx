import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { BUDGET_DEFAULTS } from '../mapping/budgets.js';
import { Doc, REPOSITORY_ROOT } from '../testing/doc.js';

const readme = new Doc('docs/demo-stack.md');
const flat = readme.text.replace(/\s+/g, ' ');

interface Expectation {
  readonly node: { readonly type: string; readonly id: string };
  readonly via?: string;
  readonly ids?: readonly string[];
  readonly count?: number;
}
interface Case {
  readonly id: string;
  readonly expect: readonly Expectation[];
}
const file = parse(readFileSync(join(REPOSITORY_ROOT, 'domain-packs/banking-fraud/cases.yaml'), 'utf8')) as { preset: { entity: { type: string; id: string }; case_ref: string }; cases: Case[] };

const WINDOW = readFileSync(join(REPOSITORY_ROOT, 'apps/web/src/api/expand-window.ts'), 'utf8');
const HEAVY = readFileSync(join(REPOSITORY_ROOT, 'apps/web/src/banner/heavy-banner.ts'), 'utf8');
const EXPAND_COPY = readFileSync(join(REPOSITORY_ROOT, 'apps/web/src/workspace/expand-copy.ts'), 'utf8');

describe('the case in the demo stack page', () => {
  it('starts at the preset account with its referral', () => {
    expect(flat).toContain(`starts at the account \`${file.preset.entity.id}\``);
    expect(flat).toContain(`the referral \`${file.preset.case_ref}\``);
  });

  it('lists the six accounts, the device and the address of the first case, as the file does', () => {
    const [device, address] = (file.cases[0]?.expect ?? []).filter((row) => row.ids !== undefined);
    expect(device?.ids).toEqual(address?.ids);
    expect(device?.ids).toHaveLength(6);
    for (const id of device?.ids ?? []) expect(flat).toContain(`\`${id}\``);
    expect(flat).toContain(`the device \`${device?.node.id}\``);
    expect(flat).toContain(`the address \`${address?.node.id}\``);
    const listed = [...flat.matchAll(/`(AC-\d+)`/g)].map((match) => match[1]);
    expect([...new Set(listed)].sort()).toEqual([...(device?.ids ?? [])].sort());
  });

  it('names the stop-list device of the second case and a first page of the default size', () => {
    const device = (file.cases[1]?.expect ?? []).find((row) => row.count !== undefined);
    expect(flat).toContain(`a device on a stop list, \`${device?.node.id}\`, that ${(device?.count ?? 0).toLocaleString('en-US')} accounts use`);
    expect(flat).toContain(`loads a first page of at most ${BUDGET_DEFAULTS.defaultPage} accounts`);
    expect(flat).toContain(`not all ${(device?.count ?? 0).toLocaleString('en-US')}`);
    expect(flat).toContain(`"Expand 1 type (up to ${BUDGET_DEFAULTS.defaultPage} each)"`);
    expect(flat).toContain(`Continue with ${BUDGET_DEFAULTS.defaultPage}`);
  });

  it('describes the expansion of the stop-list device as the web client makes it: a window of the last days, a warning over the threshold, the labels of the checklist and of the status line', () => {
    const days = /const DEFAULT_WINDOW_DAYS = (\d+);/.exec(WINDOW)?.[1];
    expect(days).toBeDefined();
    expect(flat).toContain(`**from the last ${days} days only**`);
    expect(flat).toContain(`a time window of the last ${days} days`);
    expect(HEAVY).toContain("'Estimated ${estimateText(estimate)} matches · warning threshold ${WHOLE.format(threshold)}'".replace(/'/g, '`'));
    expect(flat).toContain('"Estimated 1,000 matches · warning threshold 500"');
    expect(EXPAND_COPY).toContain("export const EXPAND_HEADING = 'Expand by neighbor type';");
    expect(EXPAND_COPY).toContain("export const PANEL_TITLE = 'Expand relationships';");
    expect(EXPAND_COPY).toContain("export const EXPAND_WITH_FILTERS = 'Expand with filters…';");
    expect(flat).toContain('"Expand by neighbor type" opens a short checklist');
    expect(flat).toContain('"Expand with filters…" opens the "Expand relationships" panel');
    expect(flat).toContain('"9 shown · ≥ 992 not yet retrieved"');
  });
});
