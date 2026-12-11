import type { ServerResponse } from 'node:http';

const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
};

type Mode = 'available' | 'key-not-configured' | 'store-not-configured' | 'not-configured' | 'not-in-this-edition';
const PAGE = 25;
const TITLES = ['Suspicious linked accounts', 'Claim connection review', 'Jordan Lee account review', 'Merchant dispute check'];

interface Held {
  mode: Mode;
  count: number;
  changed: Set<number>;
}

const initial = (): Held => ({ mode: 'available', count: 0, changed: new Set() });

const idOf = (index: number): string => `pack-${String(index).padStart(3, '0')}`;
const uuid = (index: number): string => `0192f000-0000-7000-8000-${String(index).padStart(12, '0')}`;

/** Stand-in of the evidence pack routes for the browser tests: a mode, a number of packs newest first, and the indexes whose stored copy has changed. Synthetic names only. */
export function createEvidencePacks() {
  let held = initial();
  const itemOf = (index: number) => ({
    packId: idOf(index),
    investigationId: uuid(index),
    title: index <= TITLES.length ? (TITLES[index - 1] ?? `Case ${index}`) : `Case ${index}`,
    ref: `REF-2026-${1000 + index}`,
    sourceId: 'banking-demo',
    createdAtUtc: new Date(Date.UTC(2026, 11, 9, 14, 2) - index * 86_400_000).toISOString(),
    createdBy: 'Local user',
    sizeBytes: 412 * 1024,
    signature: held.changed.has(index) ? 'stored-copy-changed' : 'signed',
  });
  const indexOf = (packId: string): number | undefined => {
    const match = /^pack-(\d{3})$/.exec(packId);
    const index = match?.[1] === undefined ? undefined : Number(match[1]);
    return index !== undefined && index >= 1 && index <= held.count ? index : undefined;
  };
  return {
    control(body: unknown, response: ServerResponse): void {
      const wanted = (body ?? {}) as { mode?: Mode; count?: number; changed?: number[] };
      held = { mode: wanted.mode ?? 'available', count: wanted.count ?? 0, changed: new Set(wanted.changed ?? []) };
      json(response, 200, {});
    },
    reset(): void {
      held = initial();
    },
    status(response: ServerResponse): void {
      json(response, 200, held.mode === 'available' ? { available: true } : { available: false, reason: held.mode });
    },
    list(cursor: string | null, response: ServerResponse): void {
      if (held.mode !== 'available') return json(response, 503, { error: { code: 'EVIDENCE_UNAVAILABLE', message: 'x', retryable: false, traceId: 'tr-support' } });
      const start = cursor === null ? 0 : Number(cursor);
      const items = Array.from({ length: Math.max(0, Math.min(PAGE, held.count - start)) }, (_, offset) => itemOf(start + offset + 1));
      const end = start + items.length;
      json(response, 200, { items, nextCursor: end < held.count ? String(end) : null, ...(cursor === null ? { count: { value: held.count, quality: 'exact', scope: 'evidence-packs' } } : {}) });
    },
    summary(packId: string, response: ServerResponse): void {
      const index = indexOf(packId);
      if (index === undefined) return json(response, 404, { error: { code: 'NOT_FOUND', message: 'x', retryable: false, traceId: 'tr-support' } });
      if (held.changed.has(index)) return json(response, 500, { error: { code: 'EVIDENCE_PACK_DAMAGED', message: 'x', retryable: false, traceId: 'tr-support' } });
      const item = itemOf(index);
      json(response, 200, {
        status: 'stored',
        packId: item.packId,
        investigationId: item.investigationId,
        sourceId: item.sourceId,
        createdAtUtc: item.createdAtUtc,
        sizeBytes: item.sizeBytes,
        sha256: 'c'.repeat(64),
        detail: {
          captured: { entities: 10, relationships: 13, aggregateRelationships: 2, evidenceRecords: 11, queries: { value: 4, quality: 'exact', scope: 'pack-queries' }, maskedFields: 4, viewImage: 'included' },
          evidenceValuesNotShown: ['attachment_name', 'note'],
          serverVersion: '5.26.0',
          absent: [
            { kind: 'not-retrieved', count: { value: 38, quality: 'estimated', scope: 'elements' } },
            { kind: 'evidence-unavailable', count: { value: 2, quality: 'exact', scope: 'pack-evidence' } },
          ],
        },
        manifest: {
          formatVersion: 1,
          signingKeyId: '3f9c2a'.padEnd(64, '0'),
          capturedAtUtc: item.createdAtUtc,
          captureWindow: { from: item.createdAtUtc, to: item.createdAtUtc },
          counts: { nodes: 10, edges: 15, evidenceRefs: 11 },
          completeness: { partial: false, unavailableEvidenceRefs: [] },
          policy: { redactionProfile: 'investigator' },
          retention: { class: 'customer-default', legalHold: false },
        },
      });
    },
    download(packId: string, response: ServerResponse): void {
      const index = indexOf(packId);
      if (index === undefined) return json(response, 404, { error: { code: 'NOT_FOUND', message: 'x', retryable: false, traceId: 'tr-support' } });
      if (held.changed.has(index)) return json(response, 500, { error: { code: 'EVIDENCE_PACK_DAMAGED', message: 'x', retryable: false, traceId: 'tr-support' } });
      response.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="evidence-pack-${packId}.zip"` });
      response.end(Buffer.from('PK'));
    },
  };
}
