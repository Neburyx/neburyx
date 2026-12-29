import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ENTRYPOINT = readFileSync(fileURLToPath(new URL('../../../../deploy/docker/entrypoint.mjs', import.meta.url)), 'utf8');
const DOCKERFILE = readFileSync(fileURLToPath(new URL('../../../../deploy/docker/Dockerfile', import.meta.url)), 'utf8');

function loaderBody(name: string): string {
  const start = ENTRYPOINT.indexOf(`${name}: async () => {`);
  expect(start).toBeGreaterThan(-1);
  return ENTRYPOINT.slice(start, ENTRYPOINT.indexOf('\n  },', start));
}

describe('the entry point of the image', () => {
  it('loads the sealing of the audit trail with the sign-in code and the role policy, and with nothing else', () => {
    const identity = loaderBody('loadIdentity');
    expect(identity).toContain("import('./ee/audit/dist/index.js')");
    expect(identity).toContain('composeProfileExtensions([createIdentityExtension(), createPolicyExtension(), createAuditSealExtension()])');
    expect(loaderBody('load')).not.toContain('ee/audit');
  });

  it('removes old run records whatever the AI and evidence settings: apart from the other loads, with the code it takes them from', () => {
    const removal = loaderBody('loadRunRecordRemoval');
    expect(removal).toContain("import('./ee/ask/dist/index.js')");
    expect(removal).toContain('return openRunRecordRemoval;');
  });

  it('is given the code it imports: the sealing package is deployed and its files are copied into the image', () => {
    expect(DOCKERFILE).toContain('RUN pnpm --filter @neburyx/ee-audit deploy --prod /out/ee-audit');
    for (const part of ['package.json', 'node_modules', 'dist']) {
      expect(DOCKERFILE).toContain(`COPY --from=builder /out/ee-audit/${part} ./ee/audit/${part}`);
    }
  });
});
