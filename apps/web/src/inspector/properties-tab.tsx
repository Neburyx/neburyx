import { CopyButton } from '../workspace/copy-button.js';
import { COPY_ALL, COPY_ALL_LABEL, copyLabel } from './copy.js';
import type { InspectorTabProps } from './inspector-tabs.js';
import { MaskControl, MaskNote } from './mask-control.js';
import { CUT_VALUE_LINE, LEFT_OUT_LINE, cutLabel, leftOutLabel } from '../cut/cut-label.js';
import { propertyText, propertyView, type PropertyView } from './property-text.js';

export function PropertiesTab({ node }: InspectorTabProps) {
  const lines = node.properties.map((property) => ({ key: property.key, text: propertyText(property), view: propertyView(property) }));
  return (
    <div className="inspector-properties">
      <MaskControl node={node} />
      <div className="inspector-copy-all">
        <CopyButton align="start" label={COPY_ALL_LABEL} caption={COPY_ALL} text={lines.map((line) => `${line.key}: ${line.text}`).join('\n')} />
      </div>
      <dl className="inspector-rows">
        {lines.map((line) => (
          <div key={line.key} className="inspector-row">
            <dt>{line.key}</dt>
            <dd><PropertyValue view={line.view} fallback={line.text} /></dd>
            <CopyButton label={copyLabel(line.key)} text={line.text} />
          </div>
        ))}
      </dl>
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
