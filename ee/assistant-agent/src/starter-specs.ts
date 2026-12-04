import './tracing-guard-load.js';
import { createGetElementsSpec, type GetElementsOptions, type ReadToolSpec } from '@neburyx-kit/agent-kit';

/** The one file that builds the specs of the starter read tools (`kit-imports` allows the three factories here and nowhere else): each is a description of a tool, and the read it names runs through the host dispatch. */
export const getElementsSpec = (options: GetElementsOptions): ReadToolSpec => createGetElementsSpec(options);
