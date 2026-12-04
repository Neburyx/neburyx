import './tracing-guard-load.js';
import { createExpandToolSpec, createGetElementsSpec, createPathToolSpec, createSearchEntitiesSpec, type ExpandToolOptions, type GetElementsOptions, type PathToolOptions, type ReadToolSpec, type SearchEntitiesOptions } from '@neburyx-kit/agent-kit';

/** The one file that builds the specs of the starter read tools (`kit-imports` allows the factories here and nowhere else): each is a description of a tool, and the read it names runs through the host dispatch. */
export const getElementsSpec = (options: GetElementsOptions): ReadToolSpec => createGetElementsSpec(options);
export const pathToolSpec = (options: PathToolOptions): ReadToolSpec => createPathToolSpec(options);

export const searchEntitiesSpec = (options: SearchEntitiesOptions): ReadToolSpec => createSearchEntitiesSpec(options);

export const expandToolSpec = (options: ExpandToolOptions): ReadToolSpec => createExpandToolSpec(options);
