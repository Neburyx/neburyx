import { act, configure, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { testProfile } from '../dev/test-profile.js';
import { INVESTIGATION_A, INVESTIGATION_B, investigationOf, knowing, listItemOf, nodeOf, listOf } from '../investigations/test-data.js';
import { createClientState } from '../state/client-state.js';
import { renderApp } from '../test-utils.js';

beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));

const C_ID = '0192f000-0000-7000-8000-0000000000c1';
const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1', { caseRef: 'CASE-1' }), node: nodeOf('source-a', 'kind-a', 'A-1') };
const B = { investigation: investigationOf(INVESTIGATION_B, 'source-b', 'kind-a', 'C-1'), node: nodeOf('source-b', 'kind-a', 'C-1') };
const OLDER = { investigation: investigationOf('0192f000-0000-7000-8000-0000000000d1', 'source-a', 'kind-a', 'OLD-1'), node: nodeOf('source-a', 'kind-a', 'OLD-1') };
const NEWER = { investigation: investigationOf(C_ID, 'source-a', 'kind-a', 'N-1'), node: nodeOf('source-a', 'kind-a', 'N-1') };

function recording(client: ApiClient) {
  const calls: string[] = [];
  const wrapped: ApiClient = {
    getAdminSources: (cursor, signal) => client.getAdminSources(cursor, signal),
    getAdminAudit: (filters, signal) => client.getAdminAudit(filters, signal),
    createAuditExport: (request, key, signal) => (calls.push('createAuditExport'), client.createAuditExport(request, key, signal)),
    downloadAuditExport: (id, signal) => (calls.push('downloadAuditExport'), client.downloadAuditExport(id, signal)),
    getAdminUsers: (cursor, signal) => client.getAdminUsers(cursor, signal),
    getAdminTeams: (cursor, signal) => client.getAdminTeams(cursor, signal),
    getAdminTeamMembers: (teamId, cursor, signal) => client.getAdminTeamMembers(teamId, cursor, signal),
    getAdminOverview: (signal) => client.getAdminOverview(signal),
    getAdminLimits: (sourceId, signal) => client.getAdminLimits(sourceId, signal),
    putAdminLimits: (body, signal) => client.putAdminLimits(body, signal),
    getAdminAiData: (signal) => client.getAdminAiData(signal),
    getAdminSettings: (signal) => client.getAdminSettings(signal),
    testAiConnection: (signal) => (calls.push('testAiConnection'), client.testAiConnection(signal)),
    putAdminSetting: (key, body, signal) => client.putAdminSetting(key, body, signal),
    getAdminUserGrants: (id, signal) => client.getAdminUserGrants(id, signal),
    putAdminUserGrants: (id, body, signal) => client.putAdminUserGrants(id, body, signal),
    putAdminUserRole: (id, body, signal) => client.putAdminUserRole(id, body, signal),
    postAdminUserDisable: (id, body, signal) => client.postAdminUserDisable(id, body, signal),
    postAdminUserEnable: (id, body, signal) => client.postAdminUserEnable(id, body, signal),
    postAdminUserTransferInvestigations: (id, body, signal) => client.postAdminUserTransferInvestigations(id, body, signal),
    postAdminUserResetPassword: (id, signal) => client.postAdminUserResetPassword(id, signal),
    postAdminUserResetMfa: (id, signal) => client.postAdminUserResetMfa(id, signal),
    putAuditRetention: (body, signal) => client.putAuditRetention(body, signal),
    putDayRetention: (key, body, signal) => client.putDayRetention(key, body, signal),
    postAdminInvite: (body, signal) => client.postAdminInvite(body, signal),
    getAdminInvites: (cursor, signal, issuedBy) => client.getAdminInvites(cursor, signal, issuedBy),
    revokeAdminInvite: (id, signal) => client.revokeAdminInvite(id, signal),
    putThreadRetention: (body, signal) => client.putThreadRetention(body, signal),
    postAdminTeam: (body, signal) => client.postAdminTeam(body, signal),
    putAdminTeam: (teamId, body, signal) => client.putAdminTeam(teamId, body, signal),
    deleteAdminTeam: (teamId, version, signal) => client.deleteAdminTeam(teamId, version, signal),
    postAdminTeamMember: (teamId, body, signal) => client.postAdminTeamMember(teamId, body, signal),
    deleteAdminTeamMember: (teamId, userId, version, signal) => client.deleteAdminTeamMember(teamId, userId, version, signal),
    evidencePackStatus: (signal) => client.evidencePackStatus(signal),
    listEvidencePacks: (page, signal) => client.listEvidencePacks(page, signal),
    evidencePackSummary: (id, signal) => client.evidencePackSummary(id, signal),
    downloadEvidencePack: (id, signal) => client.downloadEvidencePack(id, signal),
    getMe: (signal) => (calls.push('getMe'), client.getMe(signal)),
    getSignInFacts: (signal) => client.getSignInFacts(signal),
    signOut: () => client.signOut(),
    verifyLink: (body, signal) => client.verifyLink(body, signal),
    changePassword: (body) => client.changePassword(body),
    openSignIn: (signal) => client.openSignIn(signal),
    signInWithPassword: (body, signal) => client.signInWithPassword(body, signal),
    startSingleSignOn: (body, signal) => client.startSingleSignOn(body, signal),
    signInWithCode: (body, signal) => client.signInWithCode(body, signal),
    openLink: (body, signal) => client.openLink(body, signal),
    finishLink: (body, signal) => client.finishLink(body, signal),
    sessionLost: (listener) => client.sessionLost(listener),
    getPreferences: (signal) => client.getPreferences(signal),
    putPreferences: (body, signal) => client.putPreferences(body, signal),
    getAiStatus: (signal) => (calls.push('getAiStatus'), client.getAiStatus(signal)),
    getSources: (signal) => (calls.push('getSources'), client.getSources(signal)),
    readOversight: (id, signal) => (calls.push('readOversight'), client.readOversight(id, signal)),
    listOversightPage: (query, signal) => (calls.push('listOversightPage'), client.listOversightPage(query, signal)),
    getProfile: (sourceId, signal) => (calls.push(`getProfile ${sourceId}`), client.getProfile(sourceId, signal)),
    listTemplates: (sourceId, signal) => (calls.push('listTemplates'), client.listTemplates(sourceId, signal)),
    runTemplate: (id, request, key, signal) => (calls.push('runTemplate'), client.runTemplate(id, request, key, signal)),
    validatePattern: (request, signal) => (calls.push('validatePattern'), client.validatePattern(request, signal)),
    previewPattern: (request, signal) => (calls.push('previewPattern'), client.previewPattern(request, signal)),
    runPattern: (request, key, signal) => (calls.push('runPattern'), client.runPattern(request, key, signal)),
    listPatterns: (query, signal) => (calls.push('listPatterns'), client.listPatterns(query, signal)),
    savePattern: (request, signal) => (calls.push('savePattern'), client.savePattern(request, signal)),
    changePattern: (id, request, signal) => (calls.push('changePattern'), client.changePattern(id, request, signal)),
    deletePattern: (id, version, signal) => (calls.push('deletePattern'), client.deletePattern(id, version, signal)),
    copyPattern: (id, signal) => (calls.push('copyPattern'), client.copyPattern(id, signal)),
    runSavedPattern: (id, request, key, signal) => (calls.push('runSavedPattern'), client.runSavedPattern(id, request, key, signal)),
    ask: (request, signal) => (calls.push('ask'), client.ask(request, signal)),
    askContinue: (request, signal) => (calls.push('askContinue'), client.askContinue(request, signal)),
    assistantTurn: (request, signal) => (calls.push('assistantTurn'), client.assistantTurn(request, signal)),
    assistantThread: (id, mask, signal) => (calls.push('assistantThread'), client.assistantThread(id, mask, signal)),
    clearAssistantThread: (id, signal) => (calls.push('clearAssistantThread'), client.clearAssistantThread(id, signal)),
    listAssistantThreads: (query, signal) => (calls.push('listAssistantThreads'), client.listAssistantThreads(query, signal)),
    lookupAssistantChats: (ids, signal) => (calls.push('lookupAssistantChats'), client.lookupAssistantChats(ids, signal)),
    summarize: (request, key, signal) => (calls.push('summarize'), client.summarize(request, key, signal)),
    copyToNotes: (id, request, signal) => (calls.push('copyToNotes'), client.copyToNotes(id, request, signal)),
    readAiNotes: (id, mask, signal) => (calls.push('readAiNotes'), client.readAiNotes(id, mask, signal)),
    readScreening: (id, screeningId, mask, signal) => (calls.push('readScreening'), client.readScreening(id, screeningId, mask, signal)),
    testSource: (sourceId, signal) => (calls.push('testSource'), client.testSource(sourceId, signal)),
    getEntity: (ref, options, signal) => (calls.push('getEntity'), client.getEntity(ref, options, signal)),
    getEdge: (ref, options, signal) => (calls.push('getEdge'), client.getEdge(ref, options, signal)),
    openInvestigation: (request, signal) => (calls.push('openInvestigation'), client.openInvestigation(request, signal)),
    getInvestigation: (id, signal) => (calls.push('getInvestigation'), client.getInvestigation(id, signal)),
    listInvestigations: (limit, signal) => (calls.push('listInvestigations'), client.listInvestigations(limit, signal)),
    listInvestigationPage: (query, signal) => (calls.push('listInvestigationPage'), client.listInvestigationPage(query, signal)),
    listOwnedViews: (page, signal) => (calls.push('listOwnedViews'), client.listOwnedViews(page, signal)),
    saveDraft: (id, version, draft, options) => (calls.push('saveDraft'), client.saveDraft(id, version, draft, options)),
    changeInvestigationStatus: (id, status, version, signal) => (calls.push('changeInvestigationStatus'), client.changeInvestigationStatus(id, status, version, signal)),
    renameInvestigation: (id, title, version, signal) => (calls.push('renameInvestigation'), client.renameInvestigation(id, title, version, signal)),
    createExport: (id, request, key, signal) => (calls.push('createExport'), client.createExport(id, request, key, signal)),
    createEvidencePack: (id, request, key, signal) => client.createEvidencePack(id, request, key, signal),
    downloadExport: (id, signal) => (calls.push('downloadExport'), client.downloadExport(id, signal)),
    lookupDestinations: (signal) => client.lookupDestinations(signal),
    lookupPrepare: (body, signal) => client.lookupPrepare(body, signal),
    lookupSend: (token, mask, signal) => client.lookupSend(token, mask, signal),
    lookupDeny: (token, signal) => client.lookupDeny(token, signal),
    getAgentPlan: (signal) => client.getAgentPlan(signal),
    startAgentRun: (investigationId, body, key, signal) => client.startAgentRun(investigationId, body, key, signal),
    getAgentRunStatus: (investigationId, runId, signal) => client.getAgentRunStatus(investigationId, runId, signal),
    getAgentRunResult: (investigationId, runId, signal) => client.getAgentRunResult(investigationId, runId, signal),
    getAgentRunCheckedList: (investigationId, runId, signal) => client.getAgentRunCheckedList(investigationId, runId, signal),
    saveCheckedList: (investigationId, runId, signal) => client.saveCheckedList(investigationId, runId, signal),
    getSavedCheckedList: (investigationId, mask, signal) => client.getSavedCheckedList(investigationId, mask, signal),
    cancelAgentRun: (investigationId, runId, signal) => client.cancelAgentRun(investigationId, runId, signal),
    getAgentRunContinuation: (investigationId, runId, signal) => client.getAgentRunContinuation(investigationId, runId, signal),
    decideAgentRun: (investigationId, runId, body, signal) => client.decideAgentRun(investigationId, runId, body, signal),
    saveView: (id, version, view, signal) => (calls.push('saveView'), client.saveView(id, version, view, signal)),
    listViews: (id, page, signal) => (calls.push('listViews'), client.listViews(id, page, signal)),
    renameView: (id, viewId, version, name, signal) => (calls.push('renameView'), client.renameView(id, viewId, version, name, signal)),
    restoreView: (id, viewId, version, signal) => (calls.push('restoreView'), client.restoreView(id, viewId, version, signal)),
    deleteInvestigation: (id, version, signal) => (calls.push('deleteInvestigation'), client.deleteInvestigation(id, version, signal)),
    restoreInvestigation: (id, version, signal) => (calls.push('restoreInvestigation'), client.restoreInvestigation(id, version, signal)),
    deleteView: (id, viewId, version, note, signal) => (calls.push('deleteView'), client.deleteView(id, viewId, version, note, signal)),
    readRefs: (request, signal) => (calls.push('readRefs'), client.readRefs(request, signal)),
    searchEntities: (request, signal) => (calls.push('searchEntities'), client.searchEntities(request, signal)),
    searchMore: (request, signal) => (calls.push('searchMore'), client.searchMore(request, signal)),
    lookupEntity: (request, signal) => (calls.push('lookupEntity'), client.lookupEntity(request, signal)),
    previewExpansion: (request, signal) => (calls.push('previewExpansion'), client.previewExpansion(request, signal)),
    expandNeighbors: (request, signal) => (calls.push('expandNeighbors'), client.expandNeighbors(request, signal)),
    graphCoverage: (request, signal) => client.graphCoverage(request, signal),
    derivedNeighbors: (request, signal) => (calls.push('derivedNeighbors'), client.derivedNeighbors(request, signal)),
    findPaths: (request, signal) => (calls.push('findPaths'), client.findPaths(request, signal)),
  };
  return { client: wrapped, calls };
}

const openRow = async (title: string): Promise<void> => userEvent.setup().click(await screen.findByRole('link', { name: title }));
const go = (view: ReturnType<typeof renderApp>, to: number | string) => act(async () => (typeof to === 'number' ? view.router.navigate(to) : view.router.navigate(to)));
const home = async (view: ReturnType<typeof renderApp>): Promise<void> => {
  await go(view, '/');
  await screen.findByRole('heading', { name: 'Recent', level: 2 });
};
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const sourceLine = (): string => document.querySelector('section[aria-label="Source"]')?.textContent ?? '';

// The app arrives at a page 16 times, the 4 first arrivals and 12 in three rounds of Back and Forward: about 430 ms alone.
// Beside the whole workspace's parallel tests it ran 10 or more times slower, past the 5 s default; 30 s still ends a hang.
const SIXTEEN_ARRIVALS = { timeout: 30_000 };

describe('going Back and Forward between investigations opened from Recent', () => {
  it('shows each as it was, with no read of the investigation or its entity, while Home reads its list and the profiles of its rows at each arrival', SIXTEEN_ARRIVALS, async () => {
    const watched = recording(knowing([A, B]).client);
    const view = renderApp('/', watched.client, createClientState());
    await openRow('kind-a A-1');
    await screen.findByRole('heading', { name: 'kind-a A-1', level: 1 });
    await home(view);
    await openRow('kind-a C-1');
    await screen.findByRole('heading', { name: 'kind-a C-1', level: 1 });
    await screen.findByText('1 entity · 0 relationships · loaded · exact');
    const since = (): string[] => watched.calls.splice(0).filter((call) => call !== 'saveDraft');
    since();
    // the Start from a pattern card reads the preset list of the bound source; strict mode starts that read twice and aborts the first
    const arrivalAtHome = ['getProfile source-a', 'getProfile source-b', 'listInvestigations', 'listTemplates', 'listTemplates'];
    for (let round = 0; round < 3; round += 1) {
      await go(view, -1);
      expect(await screen.findByRole('heading', { name: 'Recent', level: 2 })).toBeTruthy();
      await settle();
      expect(since().sort(), 'Home reads its list and the profile of each source among its rows').toEqual(arrivalAtHome);
      await go(view, -1);
      expect(await screen.findByRole('heading', { name: 'kind-a A-1', level: 1 })).toBeTruthy();
      expect(sourceLine()).toContain('Source source-a');
      await settle();
      expect(since(), 'the first investigation returns with the profile of its source read again, and nothing else').toEqual(['getProfile source-a']);
      await go(view, 1);
      await screen.findByRole('heading', { name: 'Recent', level: 2 });
      await settle();
      expect(since().sort()).toEqual(arrivalAtHome);
      await go(view, 1);
      expect(await screen.findByRole('heading', { name: 'kind-a C-1', level: 1 })).toBeTruthy();
      expect(sourceLine()).toContain('Source source-b');
      await settle();
      expect(since(), 'the second investigation returns with the profile of its source read again, and nothing else').toEqual(['getProfile source-b']);
    }
  });

  it('shows an investigation opened elsewhere on the next visit to Home, and the earlier rows meanwhile', async () => {
    let items = [listItemOf(A.investigation)];
    const parts = knowing([A, B, NEWER], { listInvestigations: async () => ({ ok: true, value: listOf(items) }) });
    const view = renderApp('/', parts.client, createClientState());
    await screen.findByRole('link', { name: 'kind-a A-1' });
    await go(view, '/sources');
    items = [listItemOf(NEWER.investigation), listItemOf(A.investigation)];
    await home(view);
    expect(await screen.findByRole('link', { name: 'kind-a N-1' })).toBeTruthy();
    expect(document.querySelectorAll('.recent-row')).toHaveLength(2);
  });

  it('lists the rows the endpoint answers: an older investigation that was only resumed stays outside the five most recent', async () => {
    const list = [listItemOf(NEWER.investigation), listItemOf(A.investigation)];
    const parts = knowing([A, B, NEWER, OLDER], { listInvestigations: async () => ({ ok: true, value: listOf(list, true) }) });
    const view = renderApp('/', parts.client, createClientState());
    await screen.findByRole('link', { name: 'kind-a N-1' });
    await go(view, '/source-a/entity/kind-a/OLD-1');
    await screen.findByRole('heading', { name: 'kind-a OLD-1', level: 1 });
    await home(view);
    await screen.findByRole('link', { name: 'kind-a A-1' });
    expect([...document.querySelectorAll('.recent-row')].map((row) => row.querySelector('a')?.textContent)).toEqual(['kind-a N-1', 'kind-a A-1']);
    expect(screen.queryByRole('link', { name: 'kind-a OLD-1' })).toBeNull();
  });

  it('reads a profile that failed and a profile that was read again at the next visit', async () => {
    let failures = 1;
    const asked: string[] = [];
    const parts = knowing([A, B], {
      getProfile: async (sourceId: string) => {
        asked.push(sourceId);
        if (sourceId === 'source-b' && failures > 0) {
          failures -= 1;
          return { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };
        }
        return { ok: true, value: testProfile(sourceId) };
      },
    });
    const view = renderApp('/', parts.client, createClientState());
    await screen.findByRole('link', { name: 'kind-a C-1' });
    await settle();
    await go(view, '/sources');
    await screen.findByRole('heading', { name: 'Sources', level: 1 });
    asked.length = 0;
    await home(view);
    await settle();
    expect([...asked].sort()).toEqual(['source-a', 'source-b']);
  });
});
