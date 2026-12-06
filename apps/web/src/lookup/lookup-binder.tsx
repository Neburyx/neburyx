import type { PanelRegistry } from '../workspace/panel-registry.js';
import { INSPECTOR_PANEL_TOP } from '../inspector/inspector-layout.js';
import { LookupPanelContent } from './lookup-panel-content.js';
import { PANEL_COPY } from './copy.js';
import type { LookupStore } from './lookup-store.js';

const PANEL_WIDTH = 380;

/** Registers the panel of an outside lookup while the store holds one, and takes it out when the store lets go of it. The function returned stops watching and takes the panel out. */
export function bindLookupPanel(panels: PanelRegistry, store: LookupStore): () => void {
  let remove: (() => void) | undefined;
  const Content = () => <LookupPanelContent store={store} />;
  const sync = (): void => {
    const held = store.panel.getState() !== undefined;
    if (held && remove === undefined) remove = panels.register({ id: PANEL_COPY.id, title: PANEL_COPY.title, placement: { kind: 'floating', side: 'right', top: INSPECTOR_PANEL_TOP }, initialWidth: PANEL_WIDTH, content: Content });
    else if (!held && remove !== undefined) {
      remove();
      remove = undefined;
    }
  };
  const unsubscribe = store.panel.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    remove?.();
    remove = undefined;
  };
}
