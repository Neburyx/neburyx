import type { DraftSync } from '../draft/draft-sync.js';

export interface LeavingPage {
  readonly location: { replace(url: string): void; reload(): void };
  readonly document: { readonly body: { hidden: boolean | string } };
  readonly sessionStorage: { clear(): void };
  readonly localStorage: { clear(): void };
  addEventListener(type: 'pageshow', listener: (event: Event) => void): void;
}

/**
 * Drops everything the person had here and loads the application afresh at `to`. The draft is stopped first, so nothing of it is written after this and the
 * browser asks nothing; a page the browser brings back as it was left is loaded again rather than shown. `keep` writes what the next page is to find, after
 * the storage has been emptied.
 */
export function leavePage(to: string, draft: Pick<DraftSync, 'dispose'>, page: LeavingPage = window, keep?: () => void): void {
  draft.dispose();
  for (const storage of ['sessionStorage', 'localStorage'] as const) {
    try {
      page[storage].clear();
    } catch {
      // a browser that refuses storage holds none
    }
  }
  keep?.();
  page.addEventListener('pageshow', (event) => {
    if ('persisted' in event && event.persisted === true) page.location.reload();
  });
  page.document.body.hidden = true;
  page.location.replace(to);
}
