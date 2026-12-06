import { CopyButton } from '../workspace/copy-button.js';
import { COPY_ALL, COPY_ALL_LABEL, COPY_ID, COPY_ID_LABEL, copyLabel } from './copy.js';
import type { InspectorTabProps } from './inspector-tabs.js';
import { MaskControl, MaskNote } from './mask-control.js';
import { CUT_VALUE_LINE, LEFT_OUT_LINE, LEFT_OUT_WHOLE, copyMarker, cutLabel, leftOutLabel, leftOutMarker } from '../cut/cut-label.js';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { useSessionMask } from '../state/context.js';
import { copiedIdOf } from '../workspace/copy-ids.js';
import { propertyText, propertyView, type PropertyView } from './property-text.js';

/** What Copy all properties writes after the value of a cut or left-out property, so a copy is never taken for a whole value. */
const copyAddsLine = (key: string, view: Exclude<PropertyView, { kind: 'plain' }>): string =>
  view.kind === 'cut' ? `Copy all properties adds "${copyMarker(view.cut)}" after the ${key} value.` : `Copy all properties writes "${leftOutMarker(view.cut)}" in place of the ${key} value.`;

export function PropertiesTab({ node }: InspectorTabProps) {
  const profile = useProfileWhenProvided();
  const mask = useSessionMask();
  const lines = node.properties.map((property) => ({ key: property.key, text: propertyText(property), view: propertyView(property) }));
  return (
    <div className="inspector-properties">
      <MaskControl node={node} />
      <dl className="inspector-rows">
        {lines.map((line) => (
          <div key={line.key} className={line.view.kind === 'plain' ? 'inspector-row' : 'inspector-row inspector-row-cut'}>
            <dt>{line.key}</dt>
            <dd><PropertyValue view={line.view} fallback={line.text} /></dd>
            <CopyButton label={copyLabel(line.key)} text={line.text} />
            {line.view.kind === 'left-out' ? <dd className="cut-line inspector-left-out-whole">{LEFT_OUT_WHOLE}</dd> : null}
          </div>
        ))}
      </dl>
      <div className="inspector-copy-all">
        <CopyButton align="start" label={COPY_ID_LABEL} caption={COPY_ID} text={copiedIdOf(node, profile, mask)} />
        <CopyButton align="start" label={COPY_ALL_LABEL} caption={COPY_ALL} text={lines.map((line) => `${line.key}: ${line.text}`).join('\n')} />
      </div>
      {lines.flatMap((line) => (line.view.kind === 'plain' ? [] : [<p key={line.key} className="cut-line">{copyAddsLine(line.key, line.view)}</p>]))}
      <MaskNote node={node} />
    </div>
  );
}

function PropertyValue({ view, fallback }: { readonly view: PropertyView; readonly fallback: string }) {
  if (view.kind === 'plain') return <>{fallback}</>;
  const left = view.kind === 'left-out';
  return (
    <span className={left ? 'cut-value cut-value-left-out' : 'cut-value'}>
      {left ? null : <span className="cut-value-text">{view.text}</span>}
      <span className="badge cut-chip">{left ? leftOutLabel(view.cut) : cutLabel(view.cut)}</span>
      <span className="cut-line">{left ? LEFT_OUT_LINE : CUT_VALUE_LINE(view.cut)}</span>
    </span>
  );
}
