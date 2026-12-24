import { useEffect } from 'react';
import { useBanner } from '../banner/banner-context.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { ACCESS_CHANGED_BANNER_ID, ACCESS_CHANGED_CHIP, ACCESS_CHANGED_HEADLINE, ACCESS_CHANGED_TEXT } from './access-notice-copy.js';
import { accessNoticesOf } from './access-notice.js';
import { mappingNoticesOf } from './mapping-notice.js';

/** Whether the person is to be told, of the open investigation shown, that they see less of it than when it was saved. */
export function useAccessNotice(): boolean {
  const state = useClientState();
  const noticed = useStoreSelector(accessNoticesOf(state).notice, (current) => current);
  const shownId = useStoreSelector(state.investigation, (current) => current.id);
  const open = useStoreSelector(state.investigation, (current) => current.record?.status === 'open' && current.record.sourceState === 'available');
  return open && noticed !== undefined && noticed === shownId;
}

export function AccessChangedBanner() {
  const state = useClientState();
  const banner = useBanner();
  const active = useAccessNotice();
  // a mapping change has a banner of its own, which shows once this one is dismissed; alone, this one stays
  const mappingWaits = useStoreSelector(mappingNoticesOf(state).notice, (current) => current !== undefined && current.canChange);
  useEffect(() => {
    if (!active) return undefined;
    banner.setStanding({ id: ACCESS_CHANGED_BANNER_ID, state: true, tone: 'caution', chip: ACCESS_CHANGED_CHIP, headline: ACCESS_CHANGED_HEADLINE, text: ACCESS_CHANGED_TEXT, actions: [], dismissible: mappingWaits, ...(mappingWaits ? { onDismiss: () => accessNoticesOf(state).set(undefined) } : {}) });
    return () => banner.setStanding(undefined);
  }, [active, banner, mappingWaits, state]);
  return null;
}
