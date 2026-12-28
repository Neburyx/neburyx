import { shownTitle } from '../cut/cut-label.js';
import { useEffect, useRef, useState } from 'react';
import type { InvestigationListItem } from '@neburyx/contracts';
import { useReadUnder } from '../access/held-access.js';
import type { ApiClient } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';

type Labelled = Pick<InvestigationListItem, 'sourceId' | 'sourceState' | 'startingEntity'>;

const keyOf = (item: Labelled): string => `${item.sourceId}\u0000${item.startingEntity?.entityType ?? ''}\u0000${item.startingEntity?.stableId ?? ''}`;

/** The label of a starting entity as the source gives it now, or `undefined` while it is not read, was not found or could not be read. */
export type Labels = ReadonlyMap<string, string>;

export const labelOf = (labels: Labels, item: Labelled): string | undefined => labels.get(keyOf(item));

/** A label as it was read, and the access it was read under. */
interface ReadLabel {
  readonly title: string;
  readonly access: string | undefined;
}

/**
 * Reads the labels of the starting entities of the rows shown, one call for each source, after the rows are drawn. Only rows not asked for before are read, a row of a source that is removed or
 * re-pointed is not, nor one that may not be asked about, and an answer that comes after the filters changed is dropped, its rows being asked for again if they are still shown. A label is given only while the record gives its source the
 * access it was read under, and is read again under another. Nothing is written back, and a failure leaves the row as it is until the list is read again.
 */
export function useRowLabels<Row extends Labelled>(client: ApiClient, items: readonly Row[] | undefined, listKey: string, grantsLost: number, mayAsk: (item: Row) => boolean): Labels {
  const [labels, setLabels] = useState<ReadonlyMap<string, ReadLabel & { readonly sourceId: string }>>(new Map());
  const [dropped, setDropped] = useState(0);
  /** What was asked for, and under which access. */
  const asked = useRef(new Map<string, { under: string | undefined; failed?: true }>());
  const readItems = useRef(items);
  const abort = useRef(new AbortController());
  const current = useRef(listKey);
  current.current = listKey;
  const readUnder = useReadUnder();
  const under = useRef(readUnder);
  under.current = readUnder;
  const admitted = useRef<(item: Row) => boolean>(mayAsk);
  admitted.current = mayAsk;
  /** The answers the record was read again for, each once: a server that goes on answering otherwise is not asked about for ever. */
  const behind = useRef(new Set<string>());

  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    asked.current.clear();
    setLabels((held) => (held.size === 0 ? held : new Map()));
    return () => controller.abort();
  }, [grantsLost]);

  useEffect(() => {
    if (items === undefined) return;
    // what failed is asked again when the list is read again, not for a change of the record alone, which a refusing source sets off itself
    if (readItems.current !== items) {
      readItems.current = items;
      for (const [key, entry] of asked.current) if (entry.failed === true) asked.current.delete(key);
    }
    const bySource = new Map<string, Labelled[]>();
    for (const item of items) {
      const start = item.startingEntity;
      if (start === null || item.sourceState !== 'available') continue;
      const key = keyOf(item);
      // asked under another access, it is asked again: what was not there then may be now
      const before = asked.current.get(key);
      if (before !== undefined && under.current.moved(item.sourceId, before.under)) asked.current.delete(key);
      if (asked.current.has(key) || !admitted.current(item)) continue;
      bySource.set(item.sourceId, [...(bySource.get(item.sourceId) ?? []), item]);
    }
    for (const [sourceId, rows] of bySource) {
      const entities = rows.flatMap((item) => (item.startingEntity === null || item.startingEntity.stableId === undefined ? [] : [{ sourceId, entityType: item.startingEntity.entityType, stableId: item.startingEntity.stableId }]));
      // only the latest asking about a row says anything about it
      const asking: { under: string | undefined; failed?: true } = { under: under.current.now(sourceId) };
      for (const item of rows) asked.current.set(keyOf(item), asking);
      // one read of the source: 10 s at most
      const { signal: held } = abort.current;
      void boundedRead((signal) => client.readRefs({ sourceId, mask: true, entities, edges: [], aggregates: [], derived: [] }, signal), held).then((result) => {
        if (held.aborted) return;
        const mine = rows.filter((item) => asked.current.get(keyOf(item)) === asking);
        if (mine.length === 0) return;
        if (current.current !== listKey) {
          for (const item of mine) asked.current.delete(keyOf(item));
          setDropped((count) => count + 1);
          return;
        }
        if (!result.ok) {
          asking.failed = true;
          return;
        }
        asking.under = result.value.access;
        const answeredRows = new Set(mine.map(keyOf));
        setLabels((held) => {
          const next = new Map(held);
          for (const key of answeredRows) next.delete(key);
          for (const node of result.value.nodes) {
            const key = `${node.ref.sourceId}\u0000${node.ref.entityType}\u0000${node.ref.stableId}`;
            if (answeredRows.has(key)) next.set(key, { title: shownTitle(node.display), access: result.value.access, sourceId: node.ref.sourceId });
          }
          return next;
        });
        // the record is behind the answer
        const answered = `${sourceId}\u0000${result.value.access ?? ''}`;
        if (!behind.current.has(answered) && under.current.moved(sourceId, result.value.access)) {
          behind.current.add(answered);
          under.current.reread();
        }
      });
    }
  }, [client, items, listKey, dropped, grantsLost, readUnder.record]);

  return new Map([...labels].flatMap(([key, label]) => (readUnder.given(label.sourceId, label.access) ? [[key, label.title] as const] : [])));
}
