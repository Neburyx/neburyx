import { useEffect } from 'react';
import { useProfile } from '../canvas/profile-context.js';
import { useClientState, useLoadedGraph, useSessionMask } from '../state/context.js';
import { elementKey } from '../state/keys.js';
import type { TableDrill } from '../state/presentation-state.js';
import { entityRows } from './row-model.js';
import { useShownRows } from './use-shown-rows.js';
import { useTablePhase } from './use-table-phase.js';

/** Ends a narrowing whose entity stops being shown, also while the drawer is closed, and keeps its name as it was last shown. A view being read again shows nothing and ends nothing. */
export function DrillWatch({ drill }: { readonly drill: TableDrill }) {
  const state = useClientState();
  const shown = useShownRows();
  const loaded = useLoadedGraph();
  const profile = useProfile();
  const mask = useSessionMask();
  const ready = useTablePhase().kind === 'ready';
  useEffect(() => {
    if (!ready) return;
    const isTarget = (node: (typeof loaded.nodes)[number]): boolean => elementKey(node.ref) === drill.entity;
    const there = shown.nodes.find(isTarget);
    const node = there ?? loaded.nodes.find(isTarget);
    const [row] = node === undefined ? [] : entityRows([node], [], profile);
    // an entity no longer loaded keeps its last name only while it was read with the setting now in force
    const name = row !== undefined ? { text: row.title.text, mask } : drill.name?.mask === mask ? drill.name : undefined;
    const gone = there === undefined;
    if (gone || name?.text !== drill.name?.text || name?.mask !== drill.name?.mask) state.presentation.setTableDrill({ ...drill, name, gone });
  });
  return null;
}
