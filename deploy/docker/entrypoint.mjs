import { registerProfileExtension } from './dist/profile/extension.js';
import { composeProfileExtensions } from './dist/profile/compose.js';

registerProfileExtension({
  load: async () => {
    const { createEnterpriseExtension } = await import('./ee/ask/dist/index.js');
    const { createEvidenceExtension } = await import('./ee/evidence/dist/index.js');
    return composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()]);
  },
});

await import('./dist/cli.js');
