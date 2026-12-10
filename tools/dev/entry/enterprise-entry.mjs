import { pathToFileURL } from 'node:url';
import { registerProfileExtension } from '../../../services/api/dist/profile/extension.js';
import { composeProfileExtensions } from '../../../services/api/dist/profile/compose.js';

registerProfileExtension({
  load: async () => {
    const { createEnterpriseExtension } = await import('../../../ee/ask/dist/index.js');
    const { createEvidenceExtension } = await import('../../../ee/evidence/dist/index.js');
    return composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()]);
  },
});

const [target, ...args] = process.argv.slice(2);
process.argv = [process.argv[0], target, ...args];
await import(pathToFileURL(target).href);
