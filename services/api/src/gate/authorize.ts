import { AppError } from '../errors.js';
import { isSystemId } from './system-principal.js';
import type { GateContext, Template } from './types.js';

export function authorizeRequest(context: GateContext, template: Template): void {
  if (context.system) {
    if (template.scope !== 'system') throw new AppError('ACCESS_DENIED');
    return;
  }
  if (isSystemId(context.principal.id) || context.refused === true) throw new AppError('ACCESS_DENIED');
}
