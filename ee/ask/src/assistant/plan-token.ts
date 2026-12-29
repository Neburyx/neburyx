import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ASK_CONTINUE_LIFETIME_MS, ASSISTANT_PLAN_MAX_CHARACTERS, ASSISTANT_PLAN_PATTERN, assistantPlanSchema, type AssistantPlan, type AssistantPlanStep } from '@neburyx/contracts';
import { canonicalText } from '../questions/canonical.js';
import type { ItemAccess } from '../questions/item-access.js';

const LABEL = 'assistant-confirmation';
/** A plan outlives the row that makes it single-use by a minute, so an expired confirmation is found at its row and said so, not mistaken for a plan that does not verify. */
const PLAN_LIFETIME_MS = ASK_CONTINUE_LIFETIME_MS + 60_000;
const SEGMENT = /^[A-Za-z0-9_-]+$/;
/** What the key of the payload is derived from. It is no canonical text, so no token's signature is ever this key. */
const KEY_TEXT = 'assistant-confirmation-payload';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type Plan = AssistantPlan;
export type PlanStep = AssistantPlanStep;

/** What a plan is bound to: who may send it, where, for which tool definition and under which masking and access; and, in the token, when it expires. */
export interface PlanBinding {
  readonly principalId: string;
  readonly sourceId: string;
  readonly investigationId: string;
  /** A fingerprint of the definition of the tool the plan waits on, so a plan does not outlive a change of what that tool runs. */
  readonly definition: string;
  readonly mask: boolean;
  readonly access: ItemAccess;
}

export const hashText = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
export const hashKeys = (keys: readonly string[]): string => hashText(canonicalText([LABEL, 'view', [...keys].sort()]));

/** Who a plan is for: everything it is bound to that is known without reading anything saved. The definition it waits on is held sealed, under the same signature. */
export type PlanOwner = Omit<PlanBinding, 'definition'>;

const signedText = (owner: PlanOwner, expiresAtMs: number, payload: string): string =>
  canonicalText([LABEL, 2, owner.principalId, owner.sourceId, owner.investigationId, owner.mask, owner.access.policyVersion, owner.access.sourceIdentity, expiresAtMs, payload]);

/** The plan holds values the model wrote, which the person may not have been told, so whoever holds it cannot read it. */
function sealed(sign: (text: string) => string, plan: Plan, definition: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(sign(KEY_TEXT), 'hex'), iv);
  return Buffer.concat([iv, cipher.update(JSON.stringify({ ...plan, definition: hashText(definition) }), 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

/** The text a payload seals; throws for one that was not sealed under this key. */
export function openedPayload(sign: (text: string) => string, payload: string): string {
  const bytes = Buffer.from(payload, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(sign(KEY_TEXT), 'hex'), bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
  return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES, bytes.length - TAG_BYTES)), decipher.final()]).toString('utf8');
}

/** The plan as the panel holds it: when it expires, the plan encrypted, and the signature of both with what they are bound to. The label is its own, so it is never valid as a choice or a continue token. */
export function issuePlan(sign: (text: string) => string, binding: PlanBinding, plan: Plan, now: number): string | undefined {
  const expiresAtMs = now + PLAN_LIFETIME_MS;
  const payload = sealed(sign, assistantPlanSchema.parse(plan), binding.definition);
  const token = `${expiresAtMs}.${payload}.${sign(signedText(binding, expiresAtMs, payload))}`;
  return token.length <= ASSISTANT_PLAN_MAX_CHARACTERS && ASSISTANT_PLAN_PATTERN.test(token) ? token : undefined;
}

/** The step a plan says it waits on, its signature unchecked: only to name the tool in the record of a plan that is refused. */
export function peekWait(sign: (text: string) => string, token: string): { readonly tool: string; readonly values: Readonly<Record<string, string>> } | undefined {
  try {
    const [, payload = ''] = token.split('.');
    const held: unknown = JSON.parse(openedPayload(sign, payload));
    const parsed = assistantPlanSchema.shape.wait.safeParse(typeof held === 'object' && held !== null && 'wait' in held ? held.wait : undefined);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A plan shown to be the signature of this person, source, investigation, masking and access, and not expired; an expiry further ahead than the lifetime was not issued here. The signature is compared in constant time. Beside the plan it
 * gives whether a definition is the one the plan waits on, so that the caller reads the definition only for a plan that holds; anything else is undefined.
 */
export function openPlan(sign: (text: string) => string, token: string, owner: PlanOwner, now: number): { readonly plan: Plan; readonly waitsOn: (definition: string) => boolean } | undefined {
  if (token.length > ASSISTANT_PLAN_MAX_CHARACTERS || !ASSISTANT_PLAN_PATTERN.test(token)) return undefined;
  const [expiry = '', payload = '', signature = ''] = token.split('.');
  const expiresAtMs = Number(expiry);
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now || expiresAtMs > now + PLAN_LIFETIME_MS || !SEGMENT.test(payload)) return undefined;
  const expected = Buffer.from(sign(signedText(owner, expiresAtMs, payload)), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
  try {
    const { definition: print, ...held } = JSON.parse(openedPayload(sign, payload)) as Record<string, unknown>;
    const parsed = assistantPlanSchema.safeParse(held);
    return parsed.success ? { plan: parsed.data, waitsOn: (definition) => hashText(definition) === print } : undefined;
  } catch {
    return undefined;
  }
}

/** The plan of a token that is the signature of exactly this binding and has not expired; anything else is undefined. */
export function readPlan(sign: (text: string) => string, token: string, binding: PlanBinding, now: number): Plan | undefined {
  const opened = openPlan(sign, token, binding, now);
  return opened?.waitsOn(binding.definition) === true ? opened.plan : undefined;
}
