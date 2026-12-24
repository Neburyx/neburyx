import { useEffect, useRef } from 'react';
import type { CurrentSource } from './current-source.js';
import { useCurrentSource } from './use-current-source.js';

function sourceName(current: CurrentSource): string | undefined {
  return current.kind === 'bound' || current.kind === 'only' ? `${current.source.alias} · read-only` : undefined;
}

/** The source a page is about when it is not the one the shell has in view: a name to show with no badge, `null` for a page about no source the shell knows, or a source with its own badge, `bare` where nothing is read from it and so the name says no `read-only`. */
export type HeadingSource = string | null | { readonly alias: string; readonly synthetic: boolean; readonly bare?: true };

/** `source` replaces the line about the source in view: a name to show in its place, or `null` for a page that is about no source the shell knows, so it shows none and no Synthetic data badge. */
export function PageHeading({ title, description, source, tag, focused = false }: { readonly title: string; readonly description?: string; readonly source?: HeadingSource; readonly tag?: string; readonly focused?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focused) heading.current?.focus();
  }, [focused, title]);
  const { current, showsSyntheticBadge } = useCurrentSource();
  const own = typeof source === 'object' && source !== null ? source : undefined;
  const synthetic = own !== undefined ? own.synthetic : source === undefined && showsSyntheticBadge;
  const inView = current === undefined ? undefined : sourceName(current);
  const name = own !== undefined ? (own.bare === true ? own.alias : `${own.alias} · read-only`) : source === undefined ? inView : typeof source === 'string' ? source : undefined;
  return (
    <header className="page-heading">
      <div className="page-title">
        <h1 ref={heading} tabIndex={focused ? -1 : undefined}>
          {title}
        </h1>
        {tag === undefined ? null : <span className="page-tag">{tag}</span>}
      </div>
      {name === undefined && !synthetic ? null : (
        <div className="source-note">
          {name === undefined ? null : <span>{name}</span>}
          {synthetic ? <span className="badge">Synthetic data</span> : null}
        </div>
      )}
      {description === undefined ? null : <p>{description}</p>}
    </header>
  );
}
