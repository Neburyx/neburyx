import {
  patternRunResponseSchema,
  templateRunResponseSchema,
  type PatternPreview,
  type PatternRunHeavy,
  type PatternRunOk,
  type PatternRunResponse,
  type PatternUnavailable,
  type TemplateRunHeavy,
  type TemplateRunOk,
} from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import type { DefinitionAsk, RunRequestMaker } from '../patterns/run/definition-run-store.js';
import type { ClientState } from '../state/client-state.js';
import { namedRefs } from './check-refs.js';
import { dropContent, hold, madeBy, readIfBehind, type Held } from './gate.js';
import { markUntagged } from './held-record.js';

/** Where an answer was asked from. With no state there is no record to compare it with. */
export interface Asking {
  readonly state: ClientState | undefined;
  readonly client: ApiClient;
  readonly sourceId: string | null;
  readonly mask: boolean;
}

/** A saved run's reply is one of two shapes, told apart without the tags beside it. */
function shapeOf(reply: object): object {
  const { allowanceTag: _allowance, sourceTag: _source, reusable: _reusable, ...shape } = reply as { readonly allowanceTag?: unknown; readonly sourceTag?: unknown; readonly reusable?: unknown };
  return shape;
}

/** `checkable` is false for what holds figures only: nothing of it can be read by reference. The tags are those of the reply as it came. */
async function keep<C extends object>({ state, client, sourceId, mask }: Asking, reply: C, checkable = true, tagged: object = reply): Promise<Held<C>> {
  const made = markUntagged(madeBy(sourceId, tagged));
  const held = hold(made, reply, { ...(checkable ? { named: { refs: namedRefs(reply), mask } } : {}), fresh: true });
  const cleared = await readIfBehind(state, client, made);
  if (cleared !== undefined) dropContent(held, cleared);
  return held;
}

export type TemplateAnswer =
  | { readonly status: 'ok'; readonly held: Held<TemplateRunOk>; readonly presetId: string | undefined }
  | { readonly status: 'heavy'; readonly held: Held<TemplateRunHeavy> };

export type PatternAnswer =
  | { readonly status: 'ok'; readonly held: Held<PatternRunOk>; readonly count: number; readonly nextCursor: string | undefined }
  | { readonly status: 'heavy'; readonly held: Held<PatternRunHeavy> }
  | { readonly status: 'unavailable'; readonly answer: PatternUnavailable };

async function templateAnswer(asking: Asking, answer: TemplateRunOk | TemplateRunHeavy, tagged: object = answer): Promise<TemplateAnswer> {
  return answer.status === 'heavy' ? { status: 'heavy', held: await keep(asking, answer, false, tagged) } : { status: 'ok', held: await keep(asking, answer, true, tagged), presetId: answer.presetId };
}

async function patternAnswer(asking: Asking, answer: PatternRunResponse | PatternUnavailable, tagged: object = answer): Promise<PatternAnswer> {
  if (answer.status === 'unavailable') return { status: 'unavailable', answer };
  if (answer.status === 'heavy') return { status: 'heavy', held: await keep(asking, answer, false, tagged) };
  return { status: 'ok', held: await keep(asking, answer, true, tagged), count: answer.matches.length, nextCursor: answer.nextCursor };
}

export async function runTemplateHeld(asking: Asking, id: string, body: Parameters<ApiClient['runTemplate']>[1], key: string, signal: AbortSignal): Promise<ApiResult<TemplateAnswer>> {
  const result = await asking.client.runTemplate(id, body, key, signal);
  return result.ok ? { ok: true, value: await templateAnswer(asking, result.value) } : result;
}

export type SavedAnswer =
  | { readonly status: 'unavailable'; readonly answer: PatternUnavailable }
  | { readonly kind: 'template'; readonly answer: TemplateAnswer }
  | { readonly kind: 'pattern'; readonly answer: PatternAnswer };

/** `preset` says which answer to expect: one of the other shape is a mismatch, never shown. */
export async function runSavedHeld(asking: Asking, preset: boolean, id: string, body: Parameters<ApiClient['runSavedPattern']>[1], key: string, signal: AbortSignal): Promise<ApiResult<SavedAnswer>> {
  const result = await asking.client.runSavedPattern(id, body, key, signal, asking.sourceId ?? undefined);
  if (!result.ok) return result;
  if (result.value.status === 'unavailable') return { ok: true, value: { status: 'unavailable', answer: result.value } };
  if (preset) {
    const template = templateRunResponseSchema.safeParse(shapeOf(result.value));
    return template.success ? { ok: true, value: { kind: 'template', answer: await templateAnswer(asking, template.data, result.value) } } : { ok: false, failure: { code: 'SCHEMA_MISMATCH' } };
  }
  const pattern = patternRunResponseSchema.safeParse(shapeOf(result.value));
  return pattern.success ? { ok: true, value: { kind: 'pattern', answer: await patternAnswer(asking, pattern.data, result.value) } } : { ok: false, failure: { code: 'SCHEMA_MISMATCH' } };
}

/** The request of a pattern run from the builder: the definition and the entity it starts from, with the mask of the investigation. */
export const definitionRunRequest =
  (client: ApiClient, sourceId: string, mask: boolean, state?: ClientState): RunRequestMaker =>
  async (ask: DefinitionAsk, key, signal) => {
    if (ask.anchor === undefined) return { ok: false, failure: { code: 'UNEXPECTED_FAILURE' } };
    const result = await client.runPattern(
      {
        sourceId,
        definition: ask.definition,
        anchor: ask.anchor,
        ...(mask ? { mask: true } : {}),
        ...(ask.continue === undefined ? {} : { continue: true, limit: ask.continue.limit }),
        ...(ask.cursor === undefined ? {} : { cursor: ask.cursor }),
      },
      key,
      signal,
    );
    return result.ok ? { ok: true, value: await patternAnswer({ state, client, sourceId, mask }, result.value) } : result;
  };

/**
 * The request of a saved pattern built in the app, for the store of the run view: the route of the saved pattern with the entity of the ask (none when the pattern holds its start), the mask of the investigation, the continuation and the cursor.
 * An answer that says the pattern is unavailable passes through; an answer of the shape of a built-in run is a mismatch, never shown.
 */
export const savedRunRequest =
  (client: ApiClient, sourceId: string, id: string, mask: boolean, state?: ClientState): RunRequestMaker =>
  async (ask: DefinitionAsk, key, signal) => {
    const body = { ...(ask.anchor === undefined ? {} : { anchor: ask.anchor }), ...(mask ? { mask: true } : {}), ...(ask.continue === undefined ? {} : { continue: true, limit: ask.continue.limit }), ...(ask.cursor === undefined ? {} : { cursor: ask.cursor }) };
    const result = await client.runSavedPattern(id, body, key, signal, sourceId);
    if (!result.ok) return result;
    const asking = { state, client, sourceId, mask };
    if (result.value.status === 'unavailable') return { ok: true, value: await patternAnswer(asking, result.value) };
    const pattern = patternRunResponseSchema.safeParse(shapeOf(result.value));
    return pattern.success ? { ok: true, value: await patternAnswer(asking, pattern.data, result.value) } : { ok: false, failure: { code: 'SCHEMA_MISMATCH' } };
  };

type Previewed = Extract<Awaited<ReturnType<ApiClient['previewPattern']>>, { readonly ok: true }>['value'];

export type PreviewAnswer = { readonly status: 'ok'; readonly held: Held<PatternPreview> } | Exclude<Previewed, { readonly status: 'ok' }>;

export async function previewHeld(asking: Asking & { readonly sourceId: string }, definition: Parameters<ApiClient['previewPattern']>[0]['definition'], signal: AbortSignal): Promise<ApiResult<PreviewAnswer>> {
  const { client, sourceId, mask } = asking;
  const result = await client.previewPattern({ sourceId, definition, ...(mask ? { mask: true } : {}) }, signal);
  if (!result.ok) return result;
  const answer = result.value;
  if (answer.status !== 'ok') return { ok: true, value: answer };
  const made = markUntagged(madeBy(sourceId, answer));
  const held = hold(made, answer.preview, { named: { refs: namedRefs(answer.preview), mask }, fresh: true });
  const cleared = await readIfBehind(asking.state, client, made);
  if (cleared !== undefined) dropContent(held, cleared);
  return { ok: true, value: { status: 'ok', held } };
}
