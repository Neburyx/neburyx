import { cutLabel, leftOutLabel, titleCutLabel, shownTitle } from '../../cut/cut-label.js';
import { useId, useState } from 'react';
import type { PatternMatch, PatternRunOk } from '@neburyx/contracts';
import { elementKey } from '../../state/keys.js';
import { detailsOf, edgesOfMatch, partOf, pathOf } from './match-model.js';
import { RUN_COPY } from './run-copy.js';
import type { AddResult } from './use-add-matches.js';
import { IconLabel } from '../../shell/ui-icon.js';

const ARROWS = { out: '→', in: '←', unknown: '—' } as const;

interface Props {
  /** The place of the match among the matches of the run, from 1. */
  readonly number: number;
  readonly match: PatternMatch;
  readonly answer: PatternRunOk;
  readonly mask: boolean;
  readonly personal: (entityType: string) => readonly string[];
  readonly keyProperties: (entityType: string) => readonly string[];
  readonly keyed: (entityType: string) => boolean;
  readonly add: AddResult;
  readonly evidenceOpener: ((reference: string) => (() => void) | undefined) | undefined;
}

/** One match: its path as chips, the lines the answer carries for it, the evidence of its relationships, and Add to graph (or On the graph once its entities and relationships are there). */
export function MatchCard({ number, match, answer, mask, personal, keyProperties, keyed, add, evidenceOpener }: Props) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const evidenceId = useId();
  const detailsId = useId();
  const part = partOf(match, answer);
  const onGraph = add.onGraph(part);
  const { shown, more } = detailsOf(match, answer, mask, personal, keyProperties);
  const titles = new Map(answer.nodes.flatMap((node) => (node.display.title.trim() === '' ? [] : [[elementKey(node.ref), shownTitle(node.display)] as const])));
  const titleOf = (ref: PatternMatch['match']): string => titles.get(elementKey(ref)) ?? (mask || keyed(ref.entityType) ? RUN_COPY.hiddenEntity : ref.stableId);
  const rows = [...shown, ...(all ? more : [])];
  const whole = rows.filter((row) => row.cut === undefined);
  const cutRows = rows.filter((row) => row.cut !== undefined);
  const withEvidence = edgesOfMatch(match, answer).filter((edge) => edge.evidenceRefs.length > 0);
  return (
    <li className="run-card run-match">
      <div className="run-match-head">
        <h4 className="run-strong">
          {RUN_COPY.match} {number}
        </h4>
        {onGraph ? <span className="run-chip run-chip-accent">{RUN_COPY.onGraph}</span> : null}
      </div>
      <ol className="run-path" aria-label={RUN_COPY.path}>
        {pathOf(match, answer, mask, keyed).map((part, index) => (
          <li key={index} className={part.kind === 'entity' ? 'run-chip run-path-entity' : 'run-path-relationship'} data-gap={part.kind === 'entity' && part.gap ? 'true' : undefined}>
            {part.kind === 'relationship' ? <span aria-hidden="true">{ARROWS[part.direction]} </span> : null}
            {part.kind === 'entity' && part.name !== undefined && part.id !== undefined ? (
              <>
                <span className="run-chip-name">{part.name}</span> <span className="run-chip-id" title={part.id}>{part.id}</span>
              </>
            ) : (
              part.text
            )}
            {part.kind === 'entity' && part.titleCut !== undefined ? <span className="badge cut-chip">{titleCutLabel(part.titleCut)}</span> : null}
            {part.kind === 'relationship' ? <span aria-hidden="true"> {ARROWS[part.direction]}</span> : null}
          </li>
        ))}
      </ol>
      {rows.length === 0 ? null : (
        <div>
          {whole.length === 0 ? null : (
            <dl className="run-details" id={detailsId}>
              {whole.map((row, index) => (
                <div key={`${row.label}-${index}`} className={row.byPolicy === true ? 'run-detail run-detail-policy' : 'run-detail'}>
                  <dt>{row.label}</dt>
                  <dd>
                    {row.value}
                    {row.byPolicy === true ? <span className="run-detail-masked"> · {RUN_COPY.maskedByPolicy}</span> : null}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {cutRows.length === 0 ? null : (
            // a value that was cut or left out is told as one line, with its label under it
            <ul className="run-details run-details-cut" id={whole.length === 0 ? detailsId : undefined}>
              {cutRows.map((row, index) => (
                <li key={`${row.label}-${index}`} className="run-detail-line">
                  {titleOf(match.match)}: {row.label}
                  {row.leftOut === true ? null : <> is “{row.value}”</>}
                  {row.cut === undefined ? null : <span className="badge cut-chip run-detail-cut">{row.leftOut === true ? leftOutLabel(row.cut) : cutLabel(row.cut)}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {more.length === 0 ? null : (
        <button type="button" className="link run-details-toggle" aria-expanded={all} aria-controls={rows.length === 0 ? undefined : detailsId} onClick={() => setAll((was) => !was)}>
          {all ? RUN_COPY.showFewerProperties : RUN_COPY.showAllProperties(shown.length + more.length)}
        </button>
      )}
      {open ? (
        <div className="run-evidence" id={evidenceId}>
          <p className="run-strong">{RUN_COPY.evidence}</p>
          {withEvidence.length === 0 ? <p>{RUN_COPY.noEvidence}</p> : null}
          <ul>
            {withEvidence.map((edge) => (
              <li key={elementKey(edge.from) + elementKey(edge.to) + edge.type + edge.evidenceRefs.join()}>
                <span className="run-mono">{edge.type}</span> {titleOf(edge.from)} → {titleOf(edge.to)}
                <br />
                {edge.evidenceRefs.map((reference, index) => {
                  const opener = evidenceOpener?.(reference);
                  return (
                    <span key={reference}>
                      {index === 0 ? '' : ', '}
                      {opener === undefined ? (
                        reference
                      ) : (
                        <button type="button" className="link" onClick={opener}>
                          {reference}
                        </button>
                      )}
                    </span>
                  );
                })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="run-match-actions">
        <button type="button" className="link" aria-expanded={open} aria-controls={open ? evidenceId : undefined} onClick={() => setOpen((was) => !was)}>
          <IconLabel icon={open ? 'triangle-down' : 'triangle-right'}>{RUN_COPY.evidence}</IconLabel>
        </button>
        {onGraph ? null : (
          <button type="button" className="secondary" disabled={!add.canAdd || add.running} aria-label={`${RUN_COPY.addToGraph}, ${RUN_COPY.match} ${number}`} onClick={() => add.add(part)}>
            {RUN_COPY.addToGraph}
          </button>
        )}
      </div>
    </li>
  );
}
