import { useRef } from 'react';
import { HeaderSource } from './header-source.js';
import { InvestigationIdentity } from './investigation-identity.js';
import { Slot } from './slots.js';
import { useShortHeader } from './use-short-header.js';

export function HeaderBar() {
  const header = useRef<HTMLElement>(null);
  useShortHeader(header);
  return (
    <header ref={header} className="header-bar" aria-label="Investigation">
      <InvestigationIdentity />
      <div className="header-actions">
        <HeaderSource />
        <Slot name="ask" />
        <Slot name="assistant" />
        <Slot name="summarize" />
        <Slot name="look-for-me" />
        <Slot name="views" />
        <Slot name="export" />
        <Slot name="save" />
      </div>
    </header>
  );
}
