import { pathToFileURL } from 'node:url';
import { registerProfileExtension } from '../../../services/api/dist/profile/extension.js';
import { composeProfileExtensions } from '../../../services/api/dist/profile/compose.js';

registerProfileExtension({
  load: async () => {
    const { createEnterpriseExtension } = await import('../../../ee/ask/dist/index.js');
    const { createEvidenceExtension } = await import('../../../ee/evidence/dist/index.js');
    return composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()]);
  },
  // apart from the rest too: old run records are removed by their age whatever the AI and evidence settings, so it turns nothing on
  loadRunRecordRemoval: async () => {
    const { openRunRecordRemoval } = await import('../../../ee/ask/dist/index.js');
    return openRunRecordRemoval;
  },
  // apart from the rest: a sign-in mode loads it, with the role policy and the sealing of the audit trail, whatever the AI and evidence settings, and it turns none of them on
  loadIdentity: async () => {
    const { createIdentityExtension } = await import('../../../ee/auth/dist/index.js');
    const { createPolicyExtension } = await import('../../../ee/policy/dist/index.js');
    const { createAuditSealExtension } = await import('../../../ee/audit/dist/index.js');
    return composeProfileExtensions([createIdentityExtension(), createPolicyExtension(), createAuditSealExtension()]);
  },
});

const [target, ...args] = process.argv.slice(2);
process.argv = [process.argv[0], target, ...args];
await import(pathToFileURL(target).href);
