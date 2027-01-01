import type { AccessDeniedReason, AskUnsupportedReason, ConflictReason, ErrorCode, EvidenceUnavailableReason, InvalidRequestReason, QueryBudgetExceededReason, SourceUnavailableReason } from './error-codes.js';
import { ERROR_CODES } from './error-codes.js';

export interface ErrorEntry {
  readonly message: string;
  readonly status: number;
  readonly retryable: boolean;
}

/** The sentence and the retry flag of each reason of `SOURCE_UNAVAILABLE`; `unreachable` is also the entry of an answer that gives no reason. */
export const SOURCE_UNAVAILABLE_ENTRIES: Readonly<Record<SourceUnavailableReason, Omit<ErrorEntry, 'status'>>> = {
  unreachable: { message: 'The source did not answer. Try again shortly.', retryable: true },
  authentication: { message: 'The source refused the login. Ask an administrator.', retryable: false },
  refused: { message: 'The source does not allow this read for the login.', retryable: false },
  'index-unavailable': { message: 'A needed index is not there, so the read was not run.', retryable: false },
  'index-building': { message: 'A needed index is still building, so the read is slow. Try again later.', retryable: true },
  'index-failed': { message: 'A needed index failed, so the read was not run.', retryable: false },
  'index-list-unreadable': { message: "The source's indexes could not be listed, so the read was not run.", retryable: false },
  'repeated-timeouts': { message: 'The source has timed out repeatedly and is being left to recover. Try again shortly.', retryable: true },
  'run-source-unavailable': { message: 'The source cannot be read for this run.', retryable: false },
};

/** The sentence of each reason of `QUERY_BUDGET_EXCEEDED`; one with no reason keeps the entry of `ERROR_TABLE`. A refused ranking is not retried as it is: the same request would be refused again. */
export const QUERY_BUDGET_EXCEEDED_ENTRIES: Readonly<Record<QueryBudgetExceededReason, Omit<ErrorEntry, 'status'>>> = {
  'ranked-read-too-costly': { message: 'This ranking would read more relationships than the source allows a ranking to read, so it was not run. Ask for a narrower read.', retryable: false },
};

/** The sentence of each reason of `CONFLICT`; a `CONFLICT` with no reason keeps the entry of `ERROR_TABLE`. */
export const CONFLICT_ENTRIES: Readonly<Record<ConflictReason, Omit<ErrorEntry, 'status'>>> = {
  'status-change-not-allowed': { message: 'An archived investigation must be reopened before it can be closed.', retryable: false },
  'investigation-read-only': { message: 'This investigation is closed or archived. Reopen it to make changes.', retryable: false },
  'source-changed': { message: 'This source now points to a different database or is no longer configured. This investigation is read-only.', retryable: false },
  'pattern-name-taken': { message: 'You already have a pattern with this name on this source. Choose another name.', retryable: false },
  'pattern-changed': { message: 'The saved pattern changed after this question was classified, so it was not run. Ask the question again to run the pattern as it is now.', retryable: false },
  'lookup-approval-expired': { message: 'This lookup was prepared too long ago, so it was not sent. Prepare it again.', retryable: false },
  'lookup-approval-used': { message: 'This lookup was already sent, cancelled or declined. Prepare it again to send it.', retryable: false },
  'lookup-changed': { message: 'Something changed since this lookup was prepared, so it was not sent. Prepare it again to see what would be sent now.', retryable: false },
  'pattern-unavailable': { message: 'The saved pattern can no longer run against the source. Ask the question again.', retryable: false },
  'lookup-running': { message: 'Another outside lookup of yours is still running. Wait for it to finish, then try again.', retryable: true },
  'run-in-progress': { message: 'You already have a run in progress or waiting. Wait for it to end or cancel it, then start again.', retryable: false },
  'record-no-longer-valid': { message: 'The access rules, the mapping or the patterns of this source changed since the run, so its result is no longer shown. Start a new run.', retryable: false },
  'run-not-ended': { message: 'The run has not ended yet. Its checked list is available when it ends.', retryable: true },
  'already-saved': { message: 'You already saved the checked list of this run.', retryable: false },
  'pack-binding-changed': { message: 'The source or its policy changed while this pack was being made, so no pack was kept. Make the pack again.', retryable: false },
  'pack-id-taken': { message: 'That evidence pack could not be stored. Try again.', retryable: true },
  'read-access-changed': { message: 'Your access changed while this was being read. Try again.', retryable: true },
  'setting-pinned': { message: 'This setting is set by the deployment and cannot be changed here.', retryable: false },
  'setting-no-provider': { message: 'No AI provider is configured, so this setting cannot be changed.', retryable: false },
  'connection-test-running': { message: 'A model connection test is already running. Wait for it to finish.', retryable: true },
  'connection-test-too-soon': { message: 'A model connection test has just run. Try again shortly.', retryable: true },
  'setting-not-configured': { message: 'This feature is not configured, so this setting cannot be changed.', retryable: false },
  'grants-changed': { message: 'These grants changed since they were opened. Reload them and make your change again.', retryable: false },
  'source-not-configured': { message: 'A source you changed is not configured. Reload the grants.', retryable: false },
  'person-disabled': { message: 'This person is disabled: access can be removed, not added or changed.', retryable: false },
  'not-editable': { message: 'This account’s access cannot be edited here.', retryable: false },
  'sensitive-not-allowed': { message: 'This person’s role cannot be given sensitive properties.', retryable: false },
  'sign-in-name-in-use': { message: 'An account already has this sign-in name.', retryable: false },
  'invite-used': { message: 'The invite was already used.', retryable: false },
  'invite-closed': { message: 'The invite is no longer open.', retryable: false },
  'invite-open': { message: 'An invite for this sign-in name is still open. Revoke it or wait until it expires.', retryable: false },
  'stale-version': { message: 'This account changed since it was shown. Reload it and make your change again.', retryable: false },
  'account-disabled': { message: 'This account is disabled: enable it first.', retryable: false },
  'account-active': { message: 'Disable this account before moving its investigations.', retryable: false },
  'recipient-not-eligible': { message: 'The person chosen cannot receive investigations. Choose an active Administrator or Investigator.', retryable: false },
  'last-administrator': { message: 'At least one active Administrator is required.', retryable: false },
  'key-mismatch': { message: 'The host operator must check the key that protects authenticators. Nothing was changed.', retryable: false },
  'team-name-in-use': { message: 'A team already has this name.', retryable: false },
  'person-not-eligible': { message: 'This person cannot be added to a team.', retryable: false },
};

/** The sentence of each reason of `ACCESS_DENIED`; a changed access is never said in more than that. */
export const ACCESS_DENIED_ENTRIES: Readonly<Record<AccessDeniedReason, Omit<ErrorEntry, 'status'>>> = {
  'access-changed': { message: 'Your access changed since this export was made. Export again to get a file that matches your current access.', retryable: false },
  'export-source-changed': { message: 'The source of this export changed since it was made. The file is no longer available.', retryable: false },
  'summary-refused': { message: 'The AI case summary could not be included, so nothing was exported.', retryable: false },
  'ai-off': { message: 'This AI feature is not available in this release yet: it is switched off, or no AI provider is configured.', retryable: false },
  'export-not-allowed': { message: 'A Viewer cannot export.', retryable: false },
  'lookup-not-allowed': { message: 'A Viewer cannot look up outside.', retryable: false },
  'role-not-allowed': { message: 'AI features are not available to your role.', retryable: false },
  'pattern-not-allowed': { message: 'Viewers can run patterns but cannot edit or save them.', retryable: false },
  'pack-access-changed': { message: 'Your access changed since this pack was made, so it cannot be downloaded. Ask the person who runs this installation for access.', retryable: false },
  'pack-source-changed': { message: 'The source of this pack has changed since it was made, so it cannot be downloaded. Make a new pack from the investigation.', retryable: false },
  'lookup-result-withheld': { message: 'The result of the lookup is not shown because your access changed while it ran.', retryable: false },
};

/** The sentence of each reason of `ASK_UNSUPPORTED`; an `ASK_UNSUPPORTED` with no reason keeps the entry of `ERROR_TABLE`. */
export const ASK_UNSUPPORTED_ENTRIES: Readonly<Record<AskUnsupportedReason, Omit<ErrorEntry, 'status'>>> = {
  'not-in-this-edition': { message: 'Ask is not available in this edition.', retryable: false },
};

/** The sentence of each reason of `EVIDENCE_UNAVAILABLE`; one with no reason keeps the entry of `ERROR_TABLE`. */
export const EVIDENCE_UNAVAILABLE_ENTRIES: Readonly<Record<EvidenceUnavailableReason, Omit<ErrorEntry, 'status'>>> = {
  'not-in-this-edition': { message: 'Evidence packs are not available in this edition.', retryable: false },
  'not-configured': { message: 'Evidence packs are not set up: no signing key and no store are configured.', retryable: false },
  'key-not-configured': { message: 'Evidence packs are not set up: no signing key is configured.', retryable: false },
  'store-not-configured': { message: 'Evidence packs are not set up: no store is configured.', retryable: false },
};

/** What an export of the audit log refused for its size says in place of the message of a view's export. */
export const AUDIT_EXPORT_TOO_LARGE_MESSAGE = 'More events match than one export holds. Choose a shorter range, or a user, action or status, then export again.';

/** The sentence of each reason of `INVALID_REQUEST`; the limit itself is in the details. */
export const INVALID_REQUEST_ENTRIES: Readonly<Record<InvalidRequestReason, Omit<ErrorEntry, 'status'>>> = {
  'password-too-short': { message: 'The password must be at least 12 characters.', retryable: false },
  'password-too-long': { message: 'The password must be at most 128 characters.', retryable: false },
  'sign-in-failed': { message: 'Sign-in failed. Check your details and try again.', retryable: false },
  'password-too-common': { message: 'This password is too common. Choose another one.', retryable: false },
  'password-not-correct': { message: 'The current password is not correct.', retryable: false },
  'code-not-correct': { message: 'That code is not correct. Enter the newest code from your authenticator.', retryable: false },
  'enrolment-expired': { message: 'This setup timed out. Scan the new code, then enter the newest code from your authenticator.', retryable: false },
  'view-image-refused': { message: 'The picture of this view was not accepted, so no pack was made.', retryable: false },
  'pack-too-large': { message: 'This view holds more than one evidence pack can. Hide some items, then capture again.', retryable: false },
  'export-too-large': { message: 'This view holds more than one export can. Hide some items, then export again.', retryable: false },
  'export-view-changed': { message: 'Some items in this view are no longer available to you. Reload the view and try again.', retryable: false },
  'pattern-limit': { message: 'You have saved as many patterns on this source as are allowed. Delete one, then save again.', retryable: false },
  'ai-notes-full': { message: 'The AI notes of this view cannot take another summary.', retryable: false },
  'ai-notes-entry-too-large': { message: 'This summary is too large to keep as AI notes.', retryable: false },
  'draft-over-read-limit': { message: 'There is too much here to save. Your latest changes are not saved.', retryable: false },
  'continue-invalid': { message: 'This continue is no longer valid. Ask the question again.', retryable: false },
  'pattern-personal-condition': { message: 'A saved pattern cannot hold a condition on personal data. Remove it, then save again.', retryable: false },
  'pattern-masked-condition': { message: 'This pattern has a condition on a masked property, so it cannot run. Remove the condition, then run it again.', retryable: false },
  'lookup-entity-not-taken': { message: 'This destination does not take this kind of entity.', retryable: false },
  'lookup-approval-invalid': { message: 'This lookup is not valid, so it was not sent. Prepare it again.', retryable: false },
  'lookup-nothing-to-send': { message: 'None of the values this destination takes is available to send for this item, so there is nothing to confirm.', retryable: false },
  'file-query-text': { message: 'This query is not allowed to run.', retryable: false },
  'file-query-intent': { message: 'This question has no query for this source.', retryable: false },
  'file-query-values': { message: 'The values of this question do not match its query.', retryable: false },
  'file-query-result': { message: 'This query returned something that cannot be drawn on the graph.', retryable: false },
  'file-query-masked': { message: 'This query uses personal data and cannot run while masking is on.', retryable: false },
  'file-query-restricted': { message: 'This query cannot run with your access to this source.', retryable: false },
  'agent-source-mismatch': { message: 'The source named is not the source of this investigation.', retryable: false },
};

export const ERROR_TABLE: Readonly<Record<ErrorCode, ErrorEntry>> = {
  QUERY_BUDGET_EXCEEDED: { message: 'Refine your filters to continue.', status: 422, retryable: true },
  QUERY_TIMEOUT: { message: 'The source did not answer in time. Try again or refine your filters.', status: 504, retryable: true },
  SOURCE_UNAVAILABLE: { ...SOURCE_UNAVAILABLE_ENTRIES.unreachable, status: 503 },
  SOURCE_BUSY: { message: 'The data source is busy. Try again shortly.', status: 503, retryable: true },
  RATE_LIMITED: { message: 'Too many requests. Try again shortly.', status: 429, retryable: true },
  UNAUTHENTICATED: { message: 'Sign in to continue.', status: 401, retryable: false },
  ACCESS_DENIED: { message: 'You do not have access to this.', status: 403, retryable: false },
  CURSOR_INVALIDATED: { message: 'This page of results is no longer valid. Start again.', status: 409, retryable: false },
  PARTIAL_RESULT: { message: 'Some results could not be loaded.', status: 206, retryable: true },
  EVIDENCE_NOT_AVAILABLE: { message: 'The evidence for this item is not available.', status: 404, retryable: false },
  CONFLICTED_VIEW_VERSION: { message: 'This view was changed elsewhere. Reload to continue.', status: 409, retryable: false },
  CONFLICT: { message: 'This item was changed elsewhere. Reload to continue.', status: 409, retryable: false },
  EXPORT_FAILED: { message: 'The export could not be created.', status: 500, retryable: true },
  ASK_UNSUPPORTED: { message: 'This question is not supported.', status: 422, retryable: false },
  EVIDENCE_UNAVAILABLE: { message: 'Evidence packs are not available.', status: 503, retryable: false },
  ASK_INTENT_INVALID: { message: 'The values of the question do not fit what Ask can run.', status: 422, retryable: false },
  INVALID_REQUEST: { message: 'The request is not valid.', status: 400, retryable: false },
  UNSUPPORTED_MEDIA_TYPE: { message: 'The request content type is not supported.', status: 415, retryable: false },
  NOT_FOUND: { message: 'Not found.', status: 404, retryable: false },
  INTERNAL_ERROR: { message: 'Something went wrong. Quote the trace ID if you contact support.', status: 500, retryable: false },
  SOURCE_MISMATCH: { message: 'The request mixes more than one source.', status: 400, retryable: false },
  RETENTION_UNAVAILABLE: { message: 'The retention setting could not be read, so nothing was changed, made or deleted. You can try again.', status: 503, retryable: true },
  AUDIT_UNAVAILABLE: { message: 'The action could not be recorded, so nothing was returned.', status: 503, retryable: true },
  EVIDENCE_PACK_DAMAGED: { message: 'This evidence pack no longer matches what was stored, so it was not returned.', status: 500, retryable: false },
  CONTINUATION_UNAVAILABLE: { message: 'This step is no longer waiting for your decision.', status: 409, retryable: false },
};

export function findMissingCodes(table: Readonly<Record<string, unknown>>): readonly ErrorCode[] {
  return ERROR_CODES.filter((code) => !(code in table));
}
