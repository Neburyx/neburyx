import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SourceSummary, TemplateListResponse } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { useRequest, type RequestState } from '../api/use-request.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { currentSource, sourceNameOf } from '../shell/current-source.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { boundedRead } from '../api/read-wait.js';

export interface SourceChoice {
  readonly sources: readonly SourceSummary[];
  readonly chosenId: string | undefined;
  readonly choose: (sourceId: string) => void;
}

/** What Home knows of the patterns of its current source: nothing to show, a source that is not configured, a source still to be chosen, or the list read for one source. */
export type HomePatterns =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'not-configured'; readonly sourceId: string }
  | { readonly kind: 'choose'; readonly choice: SourceChoice }
  | { readonly kind: 'list'; readonly sourceId: string; readonly sourceName: string; readonly list: RequestState<TemplateListResponse>; readonly reload: () => void; readonly choice: SourceChoice | undefined };

const HIDDEN: HomePatterns = { kind: 'hidden' };
const Context = createContext<HomePatterns>(HIDDEN);

export const useHomePatterns = (): HomePatterns => useContext(Context);

interface ListedSource {
  readonly id: string;
  readonly name: string;
  readonly choice: SourceChoice | undefined;
}

interface Read {
  readonly sourceId: string;
  readonly list: RequestState<TemplateListResponse>;
  readonly reload: () => void;
}

const NOT_READ: Omit<Read, 'sourceId'> = { list: { phase: 'idle' }, reload: () => undefined };

/** Reads the preset list of one source. It draws nothing and has no children, so that a new source gives a new read and leaves the page as it is. */
function Reader({ sourceId, report }: { readonly sourceId: string; readonly report: (read: Read) => void }) {
  const client = useApiClient();
  const load = useCallback((own: AbortSignal) => boundedRead((signal) => client.listTemplates(sourceId, signal), own), [client, sourceId]);
  const { state, reload } = useRequest(load);
  useEffect(() => report({ sourceId, list: state, reload }), [report, sourceId, state, reload]);
  return null;
}

/** Reads the preset list of the one source Home's patterns belong to (the source of the held investigation, else the only source, else the one chosen) and shares it, so that one read serves every card. */
export function HomePatternsProvider({ children }: { readonly children: ReactNode }) {
  const items = answeredData(useShellData().sources)?.items;
  // a source that is bound with no investigation and nothing loaded (bare Explore, or just left) holds nothing, so it does not decide which source the card is for
  const boundId = useStoreSelector(useClientState().investigation, (held) => (held.id === null && held.nodeRefs.length === 0 && held.edgeRefs.length === 0 ? null : held.sourceId));
  const current = items === undefined ? undefined : currentSource(items, boundId);
  const [chosenId, setChosenId] = useState<string | undefined>(undefined);
  const [read, setRead] = useState<Read | undefined>(undefined);
  const choice = useMemo<SourceChoice | undefined>(() => (items === undefined ? undefined : { sources: items, chosenId, choose: setChosenId }), [items, chosenId]);

  let listed: ListedSource | undefined;
  let patterns: HomePatterns = HIDDEN;
  if (current !== undefined && items !== undefined) {
    switch (current.kind) {
      case 'bound':
      case 'only':
        listed = { id: current.source.id, name: current.source.alias, choice: undefined };
        break;
      case 'bound-unknown':
        patterns = { kind: 'not-configured', sourceId: current.sourceId };
        break;
      case 'summary': {
        const chosen = items.find((item) => item.id === chosenId);
        if (chosen !== undefined) listed = { id: chosen.id, name: sourceNameOf(items, chosen.id), choice };
        else if (choice !== undefined) patterns = { kind: 'choose', choice };
        break;
      }
      case 'none':
        break;
      default: {
        const unreachable: never = current;
        return unreachable;
      }
    }
  }
  if (listed !== undefined) {
    const { list, reload } = read?.sourceId === listed.id ? read : NOT_READ;
    patterns = { kind: 'list', sourceId: listed.id, sourceName: listed.name, list, reload, choice: listed.choice };
  }

  // one tree whatever the source is: a page that were mounted again when a source is bound or chosen would end what it has under way
  return (
    <Context.Provider value={patterns}>
      {listed === undefined ? null : <Reader key={listed.id} sourceId={listed.id} report={setRead} />}
      {children}
    </Context.Provider>
  );
}
