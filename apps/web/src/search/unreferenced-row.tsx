import type { UnreferencedHit } from '@neburyx/contracts';
import { cutText, NOT_AVAILABLE, NO_REFERENCE, NO_REFERENCE_LINE, titleCutLabel } from '../cut/cut-label.js';
import { UNREFERENCED_TEXT, unreferencedLabel } from './copy.js';
import { useFocusOnMount } from './show-more.js';

/**
 * A hit with no usable stable ID, under its group: its title, its type and why nothing can be done with it. It is not a button and has no action, because it has no reference to open, add or
 * expand by. An ID over the product's cap says "No reference" and never prints the ID; a title is never shown beside "No reference": the title of an element whose ID is over the cap may be made from that ID (frame G: type and chip only). A title the gate cut ends in "…" with its label. `focus` asks for the row to take the focus when it is first drawn: the first hit of a page Show more added.
 */
export function UnreferencedRow({ hit, typeName, className, focus = false }: { readonly hit: UnreferencedHit; readonly typeName: string; readonly className: string; readonly focus?: boolean }) {
  const row = useFocusOnMount<HTMLLIElement>(focus);
  // a hit the mask holds (nothing names it, or everything it shows is masked) says only "Not available": "No reference" would tell that a hidden ID was over the cap
  // the gate says it (`masked`); an answer without the field (an old or stored one) falls back to the rule the field replaced
  const heldBack = hit.masked ?? (hit.title === '' || (hit.properties.length > 0 && hit.properties.every((property) => property.masked)));
  const masked = hit.reason === 'stable-id-over-bound' && heldBack;
  const over = hit.reason === 'stable-id-over-bound' && !masked;
  const title = masked && hit.title === '' ? NOT_AVAILABLE : hit.titleTruncated === undefined || masked ? hit.title : cutText(hit.title);
  const reason = over ? NO_REFERENCE_LINE : UNREFERENCED_TEXT;
  return (
    <li className={`${className} search-hit-unreferenced`} aria-label={over ? `${typeName}: ${NO_REFERENCE}. ${NO_REFERENCE_LINE}` : masked ? `${title}, ${typeName}` : unreferencedLabel(title, typeName)} ref={row} {...(focus ? { tabIndex: -1 } : {})}>
      <div className="search-hit-text">
        <span className="search-hit-type">{typeName}</span>
        {over ? null : <strong>{title}</strong>}
        {hit.titleTruncated === undefined || masked || over ? null : <span className="badge cut-chip">{titleCutLabel(hit.titleTruncated)}</span>}
        {over ? <span className="badge cut-chip cut-chip-no-reference">{NO_REFERENCE}</span> : null}
        {masked ? null : <span className="search-hit-context">{reason}</span>}
      </div>
    </li>
  );
}
