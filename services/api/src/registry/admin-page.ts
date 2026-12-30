import { createHash } from 'node:crypto';
import { ADMIN_SOURCES_LIMIT } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { Principal } from '../seams/seams.js';

/** A page boundary depends only on the sources this Administrator can see, including those reported as unavailable. */
export function adminPage(principal: Principal, names: readonly string[], cursors: CursorCodec, cursor: string | undefined) {
  const granted = new Set(principal.grants?.map((grant) => grant.sourceId));
  const visible = names.filter((id) => granted.has(id)).sort();
  const binding: CursorBinding = {
    source: null,
    principal: principal.id,
    policyVersion: `${principal.role}.g${principal.grantsVersion}`,
    filterHash: createHash('sha256').update(JSON.stringify(visible)).digest('hex'),
    sort: 'id',
    target: '/v1/admin/sources',
    targetVersion: '1',
  };
  const position = cursor === undefined ? 0 : cursors.verify(cursor, binding)['offset'];
  if (typeof position !== 'number' || !Number.isSafeInteger(position) || position < 0 || (position > 0 && position >= visible.length)) throw new AppError('CURSOR_INVALIDATED');
  const end = position + ADMIN_SOURCES_LIMIT;
  return { ids: visible.slice(position, end), nextCursor: visible.length > end ? cursors.mint(binding, { offset: end }) : null };
}
