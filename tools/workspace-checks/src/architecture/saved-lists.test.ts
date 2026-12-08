import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { checkSavedLists, SAVED_LIST_SCAN_ROOTS } from './saved-lists.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const check = (text: string, path: string) => checkSavedLists([{ path, text }]);

describe('a list saved anywhere but the save route', () => {
  it('reports an insert into the table outside its store', () => {
    expect(check('await client.query(`INSERT INTO checked_lists (id) VALUES ($1)`);', 'ee/ask/src/agent-run/lifecycle.ts')).toMatchObject([{ rule: 'saved-lists', specifier: 'INSERT INTO checked_lists', line: 1 }]);
    expect(check('const q = "insert into public.checked_lists (id) values ($1)";', 'services/api/src/jobs/maintenance.ts')).toContainEqual(expect.objectContaining({ specifier: 'INSERT INTO checked_lists' }));
  });

  it('reports a call of the store\'s replace outside the route, and the store named where it may not be', () => {
    const found = check("import { createPgSavedListStore } from '@neburyx/ee-ask';\nawait held.replaceOwn(id, document);", 'services/api/src/investigations/status-change.ts');
    expect(found).toContainEqual(expect.objectContaining({ specifier: 'createPgSavedListStore', line: 1 }));
    expect(found).toContainEqual(expect.objectContaining({ specifier: 'replaceOwn', line: 2 }));
    expect(check("import type { SavedListStore } from './saved-list-store.js';", 'ee/ask/src/agent-run/lifecycle.ts')).toMatchObject([{ specifier: 'saved-list-store' }]);
  });

  it('reports the host\'s own code naming a saved list, but the mapping of a refusal and the tests', () => {
    expect(check("const q = 'SELECT count(*) FROM checked_lists WHERE investigation_id = $1';", 'services/api/src/investigations/investigation-service.ts')).toMatchObject([{ specifier: 'checked_lists' }]);
    expect(check("app.get('/v1/investigations/:id/checked-lists', handler);", 'services/api/src/app.ts')).toMatchObject([{ specifier: 'checked-lists' }]);
    expect(check('details.savedListId = refusal.savedListId;', 'services/api/src/profile/mount.ts')).toEqual([]);
    expect(check('const has = await extension.hasSavedCheckedList?.(id, principalId);\nreturn { ...answer, savedCheckedList: has };', 'services/api/src/app.ts')).toMatchObject([{ specifier: 'SavedCheckedList', line: 1 }, { specifier: 'savedCheckedList', line: 2 }]);
    expect(check('return { ...answer, savedCheckedList: await extension.hasSavedCheckedList?.(id, principalId) };', 'services/api/src/profile/mount.ts')).toEqual([]);
    expect(check('SELECT * FROM checked_lists', 'services/api/src/migrate/save-route.integration.test.ts')).toEqual([]);
  });

  it('accepts the store, the route, the composition and the tests', () => {
    expect(check('const INSERT = `INSERT INTO checked_lists (id) VALUES ($1)`;', 'ee/ask/src/agent-run/saved-list-store.ts')).toEqual([]);
    expect(check("import type { SavedListStore } from './saved-list-store.js';\nawait work.replaceOwn(id, document);", 'ee/ask/src/agent-run/saved-list.ts')).toEqual([]);
    expect(check("import { createPgSavedListStore } from './agent-run/saved-list-store.js';\nconst lists = createPgSavedListStore(context);", 'ee/ask/src/index.ts')).toEqual([]);
    expect(check('await held.replaceOwn(id, document);\nINSERT INTO checked_lists', 'services/api/src/migrate/checked-lists.integration.test.ts')).toEqual([]);
  });
});

describe('the repository', () => {
  it('saves a checked list through the save route alone', () => {
    const files = loadTree(repoRoot, { include: SAVED_LIST_SCAN_ROOTS });
    expect(files.length).toBeGreaterThan(100);
    expect(formatViolations(checkSavedLists(files))).toBe('');
  });
});
