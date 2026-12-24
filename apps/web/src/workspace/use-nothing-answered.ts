import { usePeopleSignInWhenProvided } from '../shell/shell-data.js';
import { useClientState, useLoadedGraph } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { isSourceChanged } from '../state/investigation-state.js';

/** For a signed-in person, an investigation whose source is gone is answered with nothing stored of it. No count of it is then said: a zero would read as a saved layout that is empty. */
export function useNothingAnswered(): boolean {
  const signedIn = usePeopleSignInWhenProvided();
  const gone = useStoreSelector(useClientState().investigation, (held) => isSourceChanged(held.record?.sourceState));
  const graph = useLoadedGraph();
  return signedIn && gone && graph.nodes.length === 0 && graph.edges.length === 0;
}
