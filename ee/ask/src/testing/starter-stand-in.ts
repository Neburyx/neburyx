import { z } from 'zod';
import type { HostTool } from '@neburyx/ee-assistant-agent';
import type { StarterOffer } from '../assistant/starter-turn.js';

/** A test-only starter tool of the host dispatch: it counts the keys it is given, reads nothing from the source, and records what reached it. */
export function standInTool(over: { readonly name?: string; readonly seen?: Record<string, unknown>[]; readonly rows?: number; readonly bulk?: number; readonly hold?: () => Promise<void>; readonly kind?: 'analysis' | 'screening' } = {}): HostTool {
  const name = over.name ?? 'count_keys';
  return {
    kind: over.kind ?? 'analysis',
    implementation: {
      descriptor: {
        name,
        version: '1.0.0',
        kind: over.kind ?? 'analysis',
        costClass: 'low',
        inputSchema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 100 } }, required: ['keys'], additionalProperties: false },
        outputSchema: { type: 'object', properties: { count: { type: 'integer' }, echo: { type: 'array', items: { type: 'string' } } }, required: ['count'], additionalProperties: false },
      },
      description: 'Counts the keys it is given.',
      schema: z.strictObject({ keys: z.array(z.string().min(1)).max(100) }),
      run: async (args) => {
        over.seen?.push({ ...args });
        try {
          await over.hold?.();
        } catch {
          return { status: 'failed' as const, code: 'read-stopped' };
        }
        const rows = over.rows ?? 0;
        return { status: 'ok', output: { count: Array.isArray(args.keys) ? args.keys.length : 0, ...(over.bulk === undefined ? {} : { echo: Array.from({ length: over.bulk }, (_, index) => `padding-${index}-of-the-echo`) }) }, citations: [{ kind: 'element' as const, ref: { sourceId: 'src-1', entityType: 'Item', stableId: 'a-1' } }], coverage: { scope: 'page' as const, retrieved: { quality: 'exact' as const, value: rows, scope: 'page' }, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'not-retrieved' }, uncounted: 0 } };
      },
    },
  };
}

const LIMITS = {
  steps: { setting: 'STEPS', max: 12 },
  pages: { setting: 'PAGES', max: 20 },
  references: { setting: 'REFERENCES', max: 100 },
  concurrentReads: { setting: 'CONCURRENT', max: 2 },
  hops: { setting: 'HOPS', max: 4 },
  rows: { setting: 'ROWS' },
} as const;

/** The offer of a turn that offers the given starter tools, over the ceilings of the host's own limits. */
export const starterOffer = (tools: readonly HostTool[]): StarterOffer => ({
  tools: () => tools,
  operations: () => [],
  ceilings: () => ({ steps: 4, reads: 20, pages: 5, concurrentReads: 2, references: 100, hops: 4 }),
  limits: LIMITS,
});
