import './tracing-guard-load.js';
import { MAX_PAGES_CEILING } from '@neburyx-kit/agent-kit';
import { MAX_READ_REFS } from '@neburyx/contracts';

/** What the server allows one turn. Every figure comes from the host's settings; a tool's schema bound may be wider and is then clamped down to it. */
export interface HostCeilings {
  readonly steps: number;
  readonly reads: number;
  readonly pages: number;
  readonly concurrentReads: number;
  readonly references: number;
  /** The most hops a path search may ask for: the product's maximum, which clamps the library tool's own larger one. */
  readonly hops: number;
  readonly rows?: number;
}

/** A turn's settings that are above a ceiling of the server: the turn does not start, and the error names the setting, never a value. */
export class CeilingSettingError extends Error {
  readonly setting: string;
  constructor(setting: string) {
    super(`the setting ${setting} is above a ceiling of the server`);
    this.name = 'CeilingSettingError';
    this.setting = setting;
  }
}

/** The host's own setting for each ceiling that has an upper bound: its name, which an error names, and the highest value it may hold. */
export interface CeilingLimits {
  readonly steps: { readonly setting: string; readonly max: number };
  readonly pages: { readonly setting: string; readonly max: number };
  readonly references: { readonly setting: string; readonly max: number };
  readonly concurrentReads: { readonly setting: string; readonly max: number };
  readonly hops: { readonly setting: string; readonly max: number };
  readonly rows: { readonly setting: string };
}

const whole = (value: number): boolean => Number.isSafeInteger(value) && value >= 1;

/** Checks each ceiling once, when the turn starts, against the server's own: the host's limits, the library's page limit and the limit of a read by references. */
export function checkCeilings(ceilings: HostCeilings, limits: CeilingLimits): void {
  const checks: readonly (readonly [string, number, number])[] = [
    [limits.steps.setting, ceilings.steps, limits.steps.max],
    [limits.pages.setting, ceilings.pages, Math.min(limits.pages.max, MAX_PAGES_CEILING)],
    [limits.references.setting, ceilings.references, Math.min(limits.references.max, MAX_READ_REFS)],
    [limits.concurrentReads.setting, ceilings.concurrentReads, limits.concurrentReads.max],
    [limits.hops.setting, ceilings.hops, limits.hops.max],
  ];
  for (const [setting, value, ceiling] of checks) if (!whole(value) || value > ceiling) throw new CeilingSettingError(setting);
  if (!whole(ceilings.reads)) throw new CeilingSettingError(limits.pages.setting);
  if (ceilings.rows !== undefined && !whole(ceilings.rows)) throw new CeilingSettingError(limits.rows.setting);
}
