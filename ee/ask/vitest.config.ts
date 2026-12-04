import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // this applies to every suite of the package, not only the egress ones: the library's modules then run through vite's transform like the package's own. Only the egress suites replace a module of it.
    // the egress tests replace the tracing guard of the agent library, which its own loop imports: a module that vitest leaves outside its module graph cannot be replaced for the library's own imports
    server: { deps: { inline: [/@neburyx-kit\/agent-kit/u] } },
  },
});
