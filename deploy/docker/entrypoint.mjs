import { registerProfileExtension } from './dist/profile/extension.js';
import { composeProfileExtensions } from './dist/profile/compose.js';

registerProfileExtension({
  load: async () => {
    const { createEnterpriseExtension } = await import('./ee/ask/dist/index.js');
    const { createEvidenceExtension } = await import('./ee/evidence/dist/index.js');
    return composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()]);
  },
  // apart from the rest: a sign-in mode loads it whatever the AI and evidence settings, and it turns none of them on
  loadIdentity: async () => {
    const { createIdentityExtension } = await import('./ee/auth/dist/index.js');
    return createIdentityExtension();
  },
});

await import('./dist/cli.js');
