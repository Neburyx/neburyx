import { COVERAGE_SCOPE } from '@neburyx/contracts';
import type { ApiClient } from './client.js';

const UNREACHABLE = async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }) as const;

const NOT_RETRIEVED_UNKNOWN = async () => ({ ok: true, value: { notRetrieved: { quality: 'unknown', scope: COVERAGE_SCOPE }, uncounted: 0 } }) as const;

/** A client whose reads fail as unreachable unless a test supplies them. */
export function fakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  return { getMe: UNREACHABLE, getAiStatus: UNREACHABLE, getPreferences: UNREACHABLE, putPreferences: UNREACHABLE, ask: UNREACHABLE, askContinue: UNREACHABLE, assistantTurn: UNREACHABLE, assistantThread: UNREACHABLE, listAssistantThreads: UNREACHABLE, lookupAssistantChats: UNREACHABLE, clearAssistantThread: UNREACHABLE, summarize: UNREACHABLE, copyToNotes: UNREACHABLE, readAiNotes: UNREACHABLE, readScreening: UNREACHABLE, getSources: UNREACHABLE, getProfile: UNREACHABLE, listTemplates: UNREACHABLE, runTemplate: UNREACHABLE, validatePattern: UNREACHABLE, previewPattern: UNREACHABLE, runPattern: UNREACHABLE, listPatterns: UNREACHABLE, savePattern: UNREACHABLE, changePattern: UNREACHABLE, deletePattern: UNREACHABLE, copyPattern: UNREACHABLE, runSavedPattern: UNREACHABLE, testSource: UNREACHABLE, getEntity: UNREACHABLE, getEdge: UNREACHABLE, lookupEntity: UNREACHABLE, openInvestigation: UNREACHABLE, getInvestigation: UNREACHABLE, saveDraft: UNREACHABLE, deleteInvestigation: UNREACHABLE, restoreInvestigation: UNREACHABLE, deleteView: UNREACHABLE, saveView: UNREACHABLE, listViews: UNREACHABLE, restoreView: UNREACHABLE, renameView: UNREACHABLE, changeInvestigationStatus: UNREACHABLE, renameInvestigation: UNREACHABLE, createExport: UNREACHABLE, downloadExport: UNREACHABLE, readRefs: UNREACHABLE, listInvestigations: UNREACHABLE, listInvestigationPage: UNREACHABLE, listOwnedViews: UNREACHABLE, searchEntities: UNREACHABLE, searchMore: UNREACHABLE, previewExpansion: UNREACHABLE, graphCoverage: NOT_RETRIEVED_UNKNOWN, derivedNeighbors: UNREACHABLE, findPaths: UNREACHABLE, expandNeighbors: UNREACHABLE, ...overrides };
}
