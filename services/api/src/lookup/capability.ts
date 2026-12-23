import { lookupPrepareRequestSchema, lookupSendRequestSchema } from '@neburyx/contracts';
import type { RouteCapability } from '../permissions.js';
import type { InvestigationStore } from '../db/investigations-repository.js';
import { principalOf } from '../identity/request-principal.js';
import { openApproval } from './approval.js';
import type { LookupRegistry } from './registry.js';

interface Deps {
  readonly registry: LookupRegistry;
  readonly store: Pick<InvestigationStore, 'readInvestigationSourceId'>;
  readonly sign: (text: string) => string;
}

/**
 * A lookup takes a value out of the product, so it needs what an export needs. The denial of an approval asks for nothing: it sends nothing.
 * The record of a refusal names the source and the destination the request was about, as far as they are the person's own and configured.
 */
export function lookupCapabilities({ registry, store, sign }: Deps): { readonly prepare: RouteCapability; readonly send: RouteCapability } {
  const refused = (auditAction: 'lookup.prepare' | 'lookup.send', asked: (body: unknown, actorId: string) => { readonly source?: () => Promise<string | undefined>; readonly destinationId?: string }): RouteCapability => ({
    needs: 'export',
    refusal: 'lookup-not-allowed',
    auditAction,
    about: async (request) => {
      const { source, destinationId } = asked(request.body, principalOf(request).id);
      // a source that cannot be read leaves only itself out of the record
      const sourceId = await source?.().catch(() => undefined);
      const known = destinationId === undefined ? undefined : registry.get(destinationId)?.id;
      return { ...(sourceId === undefined ? {} : { sourceId }), detail: { lookup: { phase: 'refused', reason: 'lookup-not-allowed', ...(known === undefined ? {} : { destinationId: known }) } } };
    },
  });
  return {
    prepare: refused('lookup.prepare', (body, actorId) => {
      const asked = lookupPrepareRequestSchema.safeParse(body).data;
      return asked === undefined ? {} : { source: () => store.readInvestigationSourceId(asked.investigationId, actorId), destinationId: asked.destinationId };
    }),
    send: refused('lookup.send', (body, actorId) => {
      const token = lookupSendRequestSchema.safeParse(body).data?.approvalToken;
      const approval = token === undefined ? undefined : openApproval(sign, token, Date.now())?.approval;
      return approval?.actorId === actorId ? { source: () => Promise.resolve(approval.sourceId), destinationId: approval.destinationId } : {};
    }),
  };
}
