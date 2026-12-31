/**
 * Every file of the API and of `ee/` that reads the source mapping, the catalogs a route of an extension is handed from it, or a stored check report of a source, and how a person a type is hidden from is served by it. A new reader, and a
 * changed number of reads in one, fails the register test until the file is judged here again.
 */

/** A test of the answer, by its file from the root of the repository and its title. */
export interface ReaderProof {
  readonly file: string;
  readonly title: string;
}

export type ReaderRow =
  /** What the file answers is made from the person's view: it narrows the mapping itself, or its callers hand it the view's source. */
  | { readonly reads: number; readonly served: 'view'; readonly proofs: readonly ReaderProof[] }
  /** Part of the gate, whose reads have a register of their own (`gate/hidden-read-register.test.ts`). */
  | { readonly reads: number; readonly served: 'gate' }
  /** Run by the operator, at start-up or from the command line, over the whole mapping. */
  | { readonly reads: number; readonly served: 'operator'; readonly why: string }
  /** Decides something of which no answer to a person and no request to a model carries a name. */
  | { readonly reads: number; readonly served: 'identity'; readonly why: string }
  /** Serves what was stored before, under rules of its own that this register does not judge. */
  | { readonly reads: number; readonly served: 'stored'; readonly why: string };

const api = (file: string, title: string): ReaderProof => ({ file: `services/api/src/${file}`, title });
const ee = (file: string, title: string): ReaderProof => ({ file: `ee/ask/src/${file}`, title });
const view = (reads: number, ...proofs: readonly ReaderProof[]): ReaderRow => ({ reads, served: 'view', proofs });
const gate = (reads: number): ReaderRow => ({ reads, served: 'gate' });
const operator = (reads: number, why: string): ReaderRow => ({ reads, served: 'operator', why });
const identity = (reads: number, why: string): ReaderRow => ({ reads, served: 'identity', why });
const stored = (reads: number, why: string): ReaderRow => ({ reads, served: 'stored', why });

/** The proof that the mapping is narrowed for a reader of `ee/` is that of the catalogs it is handed; a test in `ee/` beside it proves what it does with them. */
const SWEEP = api('registry/hidden-sweep.test.ts', 'holds what they may see and no name of a hidden type');
const PROFILE = api('registry/hidden-profile.test.ts', 'names no hidden type, row, rule, preset, style rule or excerpt line, and keeps the rest');
const SOURCE_LIST = api('registry/hidden-source-list.test.ts', 'counts what they may see and names no demo case of a hidden type');
const ADMIN_TABLE = api('registry/admin-sources.test.ts', 'counts the permitted mapping only and records a single list delivery');
const GRANT_EDITOR = api('directory/person-grants.test.ts', 'answers every configured source to an Administrator who holds none, with one event that names the person alone');
const SOURCE_TEST = api('registry/hidden-source-list.test.ts', 'leaves out every finding, verdict and count of what they may not see, and stores all of it');
const HEALTH = api('registry/hidden-health.test.ts', 'is what a source without the hidden entity type would give');
const PATTERN_CHECKS = api('patterns/hidden-pattern-checks.test.ts', 'judges %s as one to a type the source does not declare');
const WITHHELD = api('patterns/saved-pattern-withheld.test.ts', 'answers every request about another person’s withheld shared pattern as not found, with nothing written or read');
const SEARCH = api('search/search-hidden-types.test.ts', 'leaves a restricted relationship type out of the evidence search, its pages, the counts and the context');
/** The catalogs a route of an extension is handed: what every reader of them in `ee/` sees. */
const CATALOGS = api('registry/route-catalogs.test.ts', 'name no hidden type and no relationship that joins one');
const AGENT_RUN = api('profile/agent-start.test.ts', 'completes on the visible types with no model, and its status, checked list, result and record name nothing hidden');
const DRAFTS = ee('assistant/agent-turn.test.ts', 'gives the answer, and tells the model, exactly as for a name nothing declares, for %s');
const REGISTRY = ee('assistant/restricted-registry.test.ts', 'name no intent, label, parameter or type that is hidden, in any request to a model');

/** What the file serves was stored before; the catalog it reads to show it is the one of the person's view (`CATALOGS`), and the stored records are judged where stored surfaces are. */
const STORED_RUN = 'shows a stored agent run, its checked list or its saved patterns';
const STORED_SCREENING = 'shows a stored screening result';
const PROGRESS = ee('assistant/step-events.test.ts', 'tells no value of a read the model asked for that names one, streamed or not, and tells a hidden and an unknown type alike');
const TYPOLOGY = ee('assistant/agent-turn.test.ts', 'asks for its instructions and the typology without what is hidden from the person');

export const MAPPING_READER_REGISTER: Readonly<Record<string, ReaderRow>> = {
  'services/api/src/app.ts': view(32, SWEEP, PROFILE, SOURCE_LIST, SOURCE_TEST, ADMIN_TABLE, GRANT_EDITOR),
  'services/api/src/overview/admin-overview.ts': view(0, api('overview/admin-overview.test.ts', 'names the newest refusal by role, action and time alone, whatever is hidden from the person'), api('overview/admin-overview.test.ts', 'releases the counts of a listed change as the Audit log does, with %s')),
  'services/api/src/audit/admin-view.ts': view(1, api('audit/admin-view.integration.test.ts', 'are released whole for a source read whole, and without names and counts where types are hidden')),
  'services/api/src/app-store.ts': operator(2, 'hands the stored check reports to the store, whose rows are judged where they are listed'),
  'services/api/src/ask/ask-runner.ts': view(9, api('ask/ask-runner.hidden-types.test.ts', 'answers a pack pattern that names a hidden type as one the list does not hold, and runs one that does not'), api('ask/ask-runner.searchable.test.ts', 'are those of the types they may see, and no hidden type is named')),
  'services/api/src/ask/patterns-lister.ts': view(1, api('ask/patterns-lister.test.ts', 'holds none that names a type the person may not see, in the list and by id')),
  'services/api/src/db/source-checks-repository.ts': operator(15, 'stores and reads whole check reports; the source list cuts what it shows'),
  'services/api/src/db/source-rebind-repository.ts': operator(1, 'asks whether a stored check saw a server, for the rebind command'),
  'services/api/src/db/sources-repository.ts': identity(3, 'reads when a source was last checked, a time and no name'),
  'services/api/src/edges/edge-reader.ts': view(9, api('edges/edge-hidden-types.test.ts', 'redirects nowhere for the record of an edge to a hidden type')),
  'services/api/src/entities/entity-reader.ts': view(0, api('investigations/hidden-types-open.test.ts', 'answers NOT_FOUND for the hidden type %s, reads nothing and makes no investigation')),
  'services/api/src/exports/export-service.ts': view(4, api('exports/export-hidden-types.test.ts', 'refuses a column of a property only a hidden type has as one no type has')),
  'services/api/src/exports/idempotency.ts': identity(1, 'where a source points goes into the hash that tells one repeated request from another, which is never answered'),
  'services/api/src/gate/allowlist.ts': gate(3),
  'services/api/src/gate/assemble.ts': gate(3),
  'services/api/src/gate/live-allowlists.ts': gate(1),
  'services/api/src/gate/normalize/aggregate.ts': gate(1),
  'services/api/src/gate/normalize/derived-run.ts': gate(2),
  'services/api/src/gate/normalize/derived.ts': gate(3),
  'services/api/src/gate/normalize/edge.ts': gate(1),
  'services/api/src/gate/normalize/expansion.ts': gate(1),
  'services/api/src/gate/normalize/file-query.ts': gate(1),
  'services/api/src/gate/normalize/model.ts': gate(4),
  'services/api/src/gate/normalize/pattern.ts': gate(1),
  'services/api/src/gate/normalize/shortest-paths.ts': gate(1),
  'services/api/src/gate/source-gate.ts': gate(1),
  'services/api/src/gate/templates/degree-preview.ts': gate(2),
  'services/api/src/gate/source-view.ts': gate(2),
  'services/api/src/graph/capture-reader.ts': identity(1, 'the database of a source, for a record of a capture'),
  'services/api/src/graph/coverage-service.ts': view(7, api('patterns/hidden-pattern-checks.test.ts', 'answers a hidden type as one the source does not declare, with the same events and no read'), api('exports/export-hidden-types.test.ts', 'is unknown, with no number, in %s')),
  'services/api/src/graph/degree-preview-service.ts': view(4, api('graph/degree-hidden-types.test.ts', 'counts the pairs of the narrowed view, each bounded and refusing a hidden label on the far node')),
  'services/api/src/graph/derived-neighbors-service.ts': view(2, api('graph/derived-hidden-types.test.ts', 'answer as if the mapping did not declare a rule that goes through a restricted type')),
  'services/api/src/graph/elements-reader.ts': view(12, api('exports/export-hidden-types.test.ts', 'leaves a hidden reference out of a %s export of a view with no count, as an undeclared one')),
  'services/api/src/graph/expand-service.ts': view(2, api('graph/expand-hidden-types.test.ts', 'answers %s as an undeclared one, and reads nothing')),
  'services/api/src/graph/read-refs-service.ts': view(16, api('graph/read-refs-hidden-types.test.ts', 'asks nothing about a restricted reference and answers it as missing, in its place')),
  'services/api/src/graph/template-list-service.ts': view(1, PROFILE, SWEEP),
  'services/api/src/graph/template-run-service.ts': view(3, api('graph/template-hidden-types.test.ts', 'answers a restricted relationship type as an undeclared one')),
  'services/api/src/identity/access-tag.ts': identity(0, 'takes the database and the mapping of a source into a keyed hash, which names nothing'),
  'services/api/src/identity/mode.ts': operator(2, 'whether every source is synthetic, which decides how sign-in may be set up'),
  'services/api/src/identity/source-decision.ts': identity(5, 'collects the names of the declared types of a source, which a decision that restricts some of them is checked against, and hashes under a key what such a decision hides and the personal marks of the source'),
  'services/api/src/init/bare-source.ts': operator(0, 'writes the first mapping file from the command line'),
  'services/api/src/investigations/investigation-service.ts': view(9, api('investigations/hidden-types-open.test.ts', 'answers NOT_FOUND for the hidden type %s, reads nothing and makes no investigation'), api('investigations/hidden-types-title.test.ts', 'is made again without it when the investigation is opened from the entity')),
  'services/api/src/investigations/mapping-change.ts': stored(5, 'says what of a saved draft the mapping no longer holds, when a saved investigation or view is opened again'),
  'services/api/src/investigations/oversight-list.ts': view(0, api('investigations/oversight-list.test.ts', 'withholds a row of a source on which a type is restricted for the reader')),
  'services/api/src/investigations/owned-view-service.ts': identity(0, 'hands the mapping to the rule for saved work of a source that changed'),
  'services/api/src/investigations/restricted-view.ts': view(8, api('investigations/hidden-types-reopen.test.ts', 'holds nothing of the type: no node, edge, group, expansion, filter, and no word that anything was left out')),
  'services/api/src/investigations/source-access.ts': view(18, api('investigations/hidden-types-open.test.ts', 'opens as today for a person nothing is hidden from'), api('audit/hidden-refusal-sweep.test.ts', 'records one denied event for a hidden type, naming no type, and reads nothing'), SWEEP),
  'services/api/src/investigations/stored-references.ts': stored(5, 'turns the identifiers of saved investigations and views into references and back'),
  'services/api/src/investigations/view-service.ts': stored(1, 'restores a saved view'),
  'services/api/src/investigations/withheld-rows.ts': stored(3, 'says which stored investigations are withheld, from the identity of each configured source, and which type name a row shows in place of a stored title; a search matches that name only on a row that is not withheld'),
  'services/api/src/lookup/load.ts': operator(2, 'checks the destinations file against the mapping at start-up'),
  'services/api/src/lookup/prepare.ts': view(3, api('lookup/prepare.test.ts', 'answers a hidden type as one the source does not declare where %s, with one denied event, no read and no approval')),
  'services/api/src/lookup/registry.ts': view(1, api('lookup/destinations-route.test.ts', 'leaves out every field of a hidden type, and a destination with none left')),
  'services/api/src/lookup/send.ts': identity(2, 'whether the source of an approved lookup is still the one it was approved on'),
  'services/api/src/masking/reveal.ts': identity(3, 'checks that a named source is configured, and lists in the audit event of a reveal every field the source marks as personal data; the event is stored, and no route and no request to a model carries it'),
  'services/api/src/migrate/command.ts': operator(0, 'the migrate command'),
  'services/api/src/migrate/enterprise-directory.ts': operator(0, 'the migrate command'),
  'services/api/src/patterns/availability.ts': view(2, WITHHELD),
  'services/api/src/patterns/preview.ts': view(3, PATTERN_CHECKS),
  'services/api/src/patterns/preview-service.ts': view(1, PATTERN_CHECKS),
  'services/api/src/patterns/saved-pattern-service.ts': view(7, WITHHELD),
  'services/api/src/patterns/saved-run-service.ts': view(1, WITHHELD),
  'services/api/src/patterns/validate.ts': view(2, PATTERN_CHECKS),
  'services/api/src/patterns/validate-service.ts': view(1, PATTERN_CHECKS),
  'services/api/src/patterns/withheld.ts': view(3, WITHHELD),
  'services/api/src/profile/command-deployment.ts': operator(2, 'gives a command of the command line the sources with their types; it runs on the host and no route answers with them'),
  'services/api/src/profile/switch.ts': operator(0, 'reads the preview switch at start-up'),
  'services/api/src/reference/resolve.ts': view(2, api('investigations/hidden-types-open.test.ts', 'answers NOT_FOUND for a hidden type keyed by a personal value, by its token or by the value')),
  'services/api/src/registry/admin-projection.ts': identity(0, 'reads where a source is, its limits and the name of its password variable for its Administrator: no name of a type'),
  'services/api/src/registry/admin-limits-save.ts': operator(0, 'the check of a save of the limits of one source by an Administrator who may read it: numbers of its budgets, no type and no name of the mapping'),
  'services/api/src/registry/admin-limits.ts': operator(2, 'the limits of one source for an Administrator who may read or save them: numbers of its budgets, no type and no name of the mapping'),
  'services/api/src/registry/etag.ts': view(1, api('registry/hidden-profile.test.ts', 'keeps its bytes and its tag when only a hidden declaration changes')),
  'services/api/src/registry/excerpt.ts': view(4, PROFILE),
  'services/api/src/registry/identity-hash.ts': identity(1, 'a hash of where a source is, which names nothing'),
  'services/api/src/registry/mapping-summary.ts': view(5, SOURCE_LIST),
  'services/api/src/registry/profile.ts': view(8, PROFILE, CATALOGS),
  'services/api/src/registry/readable-sources.ts': view(3, SWEEP),
  'services/api/src/registry/report-view.ts': view(3, SOURCE_TEST, HEALTH, api('registry/hidden-health.test.ts', 'lists the source as not checked where only a hidden failure leaves it untold whether the privileges could be read')),
  'services/api/src/registry/route-catalogs.ts': view(15, CATALOGS),
  'services/api/src/registry/summary.ts': view(2, SOURCE_LIST),
  'services/api/src/search/context-group.ts': view(2, SEARCH),
  'services/api/src/search/evidence-group.ts': view(5, SEARCH),
  'services/api/src/search/facets-group.ts': view(1, SEARCH),
  'services/api/src/search/search-service.ts': view(9, api('search/search-hidden-types.test.ts', 'refuses a filter on a hidden type as it refuses one on a type the source does not declare')),
  'services/api/src/search/searchable.ts': view(1, api('ask/ask-runner.searchable.test.ts', 'are those of the types they may see, and no hidden type is named')),
  'services/api/src/settings/day-retention.ts': operator(0, 'the retention days of the mapping file, read by a delete, an export and the settings of an Administrator: numbers, no type and no name of the mapping'),
  'services/api/src/settings/routes.ts': operator(0, 'hands the mapping to the read of the retention days for an Administrator: numbers, no type and no name of the mapping'),
  'services/api/src/source-links/source-link-service.ts': view(8, api('source-links/source-link-service.test.ts', 'refuses the link of a type that is hidden from the person as one the view does not declare, and reads nothing')),
  'services/api/src/source-ping/ping.ts': operator(2, 'checks that each source answers'),
  'services/api/src/source-ping/state.ts': operator(1, 'keeps the state of each source'),
  'services/api/src/source-rebind/command.ts': operator(1, 'the rebind command'),
  'services/api/src/source-test/check.ts': operator(0, 'the check of a whole source, whose report a route cuts to the view'),
  'services/api/src/source-test/command.ts': operator(2, 'the test-source command'),
  'services/api/src/source-test/degree-stage.ts': view(1, SOURCE_TEST),
  'services/api/src/source-test/first-contact.ts': operator(1, 'the first check of a source'),
  'services/api/src/source-test/mapping-checks.ts': view(5, SOURCE_TEST),
  'services/api/src/source-test/mapping-stage.ts': view(1, SOURCE_TEST, HEALTH),
  'services/api/src/source-test/role-views.ts': identity(0, 'narrows a source as each role sees it, to order the reads of a check; no answer carries it'),
  'services/api/src/source-test/probe.ts': operator(0, 'asks a server what it is'),
  'services/api/src/source-test/report.ts': view(0, SOURCE_TEST),
  'services/api/src/source-test/startup.ts': operator(2, 'the checks at start-up'),
  'services/api/src/source-test/tester.ts': view(1, SOURCE_TEST),
  'services/api/src/source-test/usability-refresh.ts': operator(1, 'keeps which sources have a check that counts'),
  'services/api/src/sources/credentials.ts': operator(0, 'reads the logins of the sources'),
  'services/api/src/sources/executor.ts': gate(1),
  'services/api/src/sources/write-probe.ts': operator(0, 'the write probe of the test-source command'),
  'services/api/src/start.ts': operator(7, 'composes the application from the whole configuration'),
  'services/api/src/type-rules/against-record.ts': operator(2, 'names the sources of the file whose rules are not the recorded ones, for the start and the dev reload, and the sources whose record that asks for'),
  'services/api/src/type-rules/command.ts': operator(5, 'the type-rules command, which prints the rules of the file on the host'),
  'services/api/src/type-rules/guarded-store.ts': identity(0, 'finds the source a write is of, to compare its rules with the recorded ones'),
  'services/api/src/type-rules/record.ts': operator(5, 'the record of the type rules, which names the sources of the file on the host'),
  'ee/ai-runtime/src/gate-client.ts': view(3, CATALOGS),
  'ee/ask/src/agent-run/checked-list.ts': stored(1, STORED_RUN),
  'ee/ask/src/agent-run/continuation.ts': stored(1, STORED_RUN),
  'ee/ask/src/agent-run/result.ts': stored(1, STORED_RUN),
  'ee/ask/src/agent-run/lifecycle.ts': identity(3, 'keeps with a run the types hidden from its person at the start, to tell later whether more is hidden; no answer, record or request to a model carries one'),
  'ee/ask/src/agent-run/saved-list.ts': stored(8, STORED_RUN),
  'ee/ask/src/agent-run/start.ts': identity(1, 'whether any entity type is in view at all, which tells a view that was not had from a selection that names nothing'),
  'ee/ask/src/agent-run/status.ts': stored(4, STORED_RUN),
  'ee/ask/src/assistant/agent-turn.ts': view(2, CATALOGS, TYPOLOGY, REGISTRY),
  'ee/ask/src/assistant/permitted-folder.ts': view(1, CATALOGS, REGISTRY, ee('assistant/permitted-folder.test.ts', 'leaves out an intent over a derived rule the view does not hold, and one that names what nothing declares, alike')),
  'ee/ask/src/assistant/screening-offer.ts': view(1, api('registry/route-catalogs.test.ts', 'offer screening for the types the person may see and for no other')),
  'ee/ask/src/assistant/screening-route.ts': stored(1, STORED_SCREENING),
  'ee/ask/src/assistant/starter-production.ts': view(2, CATALOGS, ee('assistant/agent-turn.starter-elements.test.ts', 'counts, for a person a type is hidden from, the elements the read returned, so one gone since its line leaves what a key never named leaves')),
  'ee/ask/src/assistant/told.ts': view(5, CATALOGS, PROGRESS, ee('assistant/follow-up.test.ts', 'offers no choice that names a type hidden from the person'), ee('assistant/told.test.ts', 'keeps only what a read returns'), ee('assistant/agent-turn.test.ts', 'offers, on a confirmation, no summary of a view none of which a read still gives back, where something of the source is hidden from the person')),
  'ee/ask/src/assistant/tool-answer.ts': view(7, CATALOGS, DRAFTS),
  'ee/ask/src/assistant/tool-step.ts': view(4, CATALOGS, TYPOLOGY, PROGRESS, ee('assistant/summary-tool.test.ts', 'gives the summarizer the names of the hidden types of the person, and no name when nothing is hidden')),
  'ee/ask/src/assistant/turn-outcome.ts': view(1, CATALOGS, TYPOLOGY),
  'ee/ask/src/assistant/verdict-overview.ts': view(1, CATALOGS, ee('assistant/verdict-overview.test.ts', 'hands the view path the names hidden from the person on the source of the turn')),
  'ee/ask/src/assistant/turn-route.ts': view(12, CATALOGS, REGISTRY, PROGRESS, ee('assistant/written-value-check.test.ts', 'is not checked when its role needs a hidden type: nothing is read and nothing is named')),
  'ee/ask/src/case-summary/read-under.ts': view(2, CATALOGS, ee('case-summary/summary-route.test.ts', 'gives the summarizer the names of the hidden types beside what the gate returned, and no name when nothing is hidden'), ee('assistant/summary-tool.test.ts', 'gives the summarizer the names of the hidden types of the person, and no name when nothing is hidden')),
  'ee/ask/src/case-summary/summary-route.ts': view(1, CATALOGS, ee('case-summary/summary-route.test.ts', 'gives the summarizer the names of the hidden types beside what the gate returned, and no name when nothing is hidden')),
  'ee/ask/src/compose-agent.ts': view(11, AGENT_RUN, CATALOGS, api('profile/agent-cycles.test.ts', 'counts as selected, for a person a type is hidden from, the holders the read gives back, so one it does not give leaves the exact nothing of the other'), api('profile/ee-ai-withheld.test.ts', 'leaves, for a person a type is hidden from, what the same request without them leaves: $name'), ee('agent-start-hidden-types.test.ts', 'plans over the selected elements that are in view for the person, and over every one when nothing is hidden')),
  'ee/ask/src/questions/question-routes.ts': view(5, CATALOGS, ee('questions/question-routes.test.ts', 'gives the classifier what is hidden from the person on the source, so that no text of the operator that names it is sent')),
};
