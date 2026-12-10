import { generateKeyPairSync } from 'node:crypto';
import { buildPack, type BuiltPack, type PackInput } from '../build-pack.js';
import { createLocalSigner } from '../signer.js';
import { readZip, zipChunks, type ZipEntry } from '../zip.js';

const end = (stableId: string) => ({ sourceId: 'alpha', entityType: 'gadget', stableId });
const storedRef = { sourceId: 'alpha', type: 'MADE_BY', from: 'gadget', to: 'gadget', stableId: 'r-1' };

export const node = (id: string, value: unknown = 'x') => ({
  ref: end(id),
  display: { title: `Gadget ${id}`, type: 'gadget' },
  properties: [{ key: 'title', value, dataClass: 'text' as const, masked: false }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});

export const edge = {
  ref: storedRef,
  from: end('a'),
  to: end('b'),
  type: 'MADE_BY',
  direction: 'from-to' as const,
  semantics: 'stored' as const,
  properties: [],
  evidenceRefs: ['ev-1', 'ev-2'],
  qualityFlags: [],
};

export const query = { templateId: 'neighbors', templateVersion: 2, templateSha256: 'a'.repeat(64), params: { id: 'g-1' }, completedAt: '2026-12-09T10:00:01Z', partial: false };

export const input = (overrides: Partial<PackInput> = {}): PackInput => ({
  manifest: {
    packId: 'pack-1',
    investigationId: 'inv-1',
    sourceId: 'alpha',
    capturedAtUtc: '2026-12-09T10:00:00Z',
    captureWindow: { from: '2026-12-09T10:00:00Z', to: '2026-12-09T10:00:05Z' },
    sourceReadContext: { database: 'neo4j', serverVersion: '5.26.0', bookmarks: ['bm-1'] },
    policy: { version: 7, principalRef: 'principal-1', redactionProfile: 'investigator' },
    completeness: { partial: false, unavailableEvidenceRefs: [] },
    retention: { class: 'customer-default', legalHold: false },
    generator: { neburyxVersion: '0.2.0' },
  },
  elements: [
    { kind: 'node', element: node('g-1') },
    { kind: 'node', element: node('g-2') },
    { kind: 'edge', element: edge },
  ],
  evidence: [{ edgeRef: storedRef, evidenceRefs: ['ev-1', 'ev-2'] }],
  queries: [query],
  ...overrides,
});

const pair = generateKeyPairSync('ed25519');
export const testPrivateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
export const testPublicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
export const testSigner = createLocalSigner(testPrivateKeyPem);

export const buildSigned = (value: PackInput): Promise<BuiltPack> => buildPack(value, testSigner);

export const joinChunks = (chunks: readonly Uint8Array[]): Uint8Array => Buffer.concat(chunks);

/** The entries of a built pack, to be changed and zipped again. */
export const entriesOfBuilt = (built: BuiltPack): ZipEntry[] => readZip(joinChunks(built.chunks));

export const zipEntries = (entries: readonly ZipEntry[]): Uint8Array => joinChunks(zipChunks(entries));

export const withEntry = (entries: readonly ZipEntry[], name: string, bytes: Uint8Array | string): ZipEntry[] => entries.map((entry) => (entry.name === name ? { name, bytes: typeof bytes === 'string' ? Buffer.from(bytes) : bytes } : entry));

export const withoutEntry = (entries: readonly ZipEntry[], name: string): ZipEntry[] => entries.filter((entry) => entry.name !== name);
