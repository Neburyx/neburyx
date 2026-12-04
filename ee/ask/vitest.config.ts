import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // the egress tests replace the tracing guard of the agent library, which its own loop imports: a module that vitest leaves outside its module graph cannot be replaced for the library's own imports
    server: { deps: { inline: [/@neburyx-kit\/agent-kit/u] } },
  },
});
