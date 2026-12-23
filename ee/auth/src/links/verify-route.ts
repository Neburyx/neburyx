import { ExtensionRefusal, linkCheckRequestSchema, linkCheckResponseSchema, signedLinkSchema, type AuditSink, type LinkOutcome, type SignInRoute } from '@neburyx/contracts';
import { checkSignedLink } from './signed-link.js';

const BODY_LIMIT = 8 * 1024;
const CHECK_ACTION = 'link.verify';

export interface LinkCheckSetting {
  /** Absent with no `links` block: then no signature can be verified. */
  readonly secret: Buffer | undefined;
  /** Refuses a link with neither a signature nor an expiry. */
  readonly requireSignature: boolean;
  /** The queued handle: a check releases nothing, so its record never holds the answer. */
  readonly audit: AuditSink | undefined;
  readonly now: () => Date;
  readonly onUnrecorded: () => void;
}

export function linkVerifyRoute(installation: () => LinkCheckSetting): SignInRoute {
  return {
    method: 'POST',
    url: '/v1/auth/links/verify',
    permission: 'principal',
    bodyLimit: BODY_LIMIT,
    requestSchema: linkCheckRequestSchema,
    responseSchema: linkCheckResponseSchema,
    handler: async (request) => {
      const { principal, traceId } = request;
      if (principal === undefined) throw new ExtensionRefusal({ code: 'UNAUTHENTICATED' });
      const { secret, requireSignature, audit, now, onUnrecorded } = installation();
      // the request is a signed link, or empty for a link with no signature
      const signed = signedLinkSchema.safeParse(linkCheckRequestSchema.parse(request.body));
      const unsigned: LinkOutcome = requireSignature ? 'not-valid' : 'accepted';
      const outcome: LinkOutcome = !signed.success ? unsigned : secret === undefined ? 'not-valid' : checkSignedLink(signed.data, secret, now());
      const event = { actorId: principal.id, actorRole: principal.role, action: CHECK_ACTION, result: outcome === 'accepted' ? ('success' as const) : ('refused' as const), traceId, detail: { link: { outcome } } };
      if (audit === undefined) onUnrecorded();
      else await audit.record(event).catch(onUnrecorded);
      return { body: { outcome } };
    },
  };
}
