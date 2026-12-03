import { clearTracingVariables } from './tracing-guard.js';

// The first import of every file that loads the LangChain stack: a module's imports run in the order written, so this runs before the stack is evaluated.
clearTracingVariables();
