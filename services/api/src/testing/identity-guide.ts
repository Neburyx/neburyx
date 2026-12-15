import { Doc } from './doc.js';

/** The blocks of docs/identity.md that an operator runs or saves, each named by the comment above it. */
export const IDENTITY_BLOCKS = ['key', 'mapping-loopback', 'tls-folder', 'certificates', 'nginx', 'compose-tls', 'compose-file', 'services', 'mapping-tls', 'start', 'invite', 'restart', 'disable', 'enable', 'recover-password', 'recover-authenticator', 'mapping-sso', 'mapping-break-glass', 'break-glass-create', 'break-glass-replace', 'break-glass-unlock', 'compose-ca', 'ca-check'] as const;

type IdentityBlock = (typeof IDENTITY_BLOCKS)[number];

export const identityGuide = new Doc('docs/identity.md');

const MARKER = /^<!-- identity:([a-z-]+) -->$/;

/** With their indentation, which `Doc.blocks` drops and YAML needs. Every fence of the guide starts its line. */
export function fencedBlocks(): readonly { readonly name: string | undefined; readonly info: string; readonly line: number; readonly text: string }[] {
  const { lines } = identityGuide;
  const found = [];
  for (let index = 0; index < lines.length; index += 1) {
    const info = /^```(.+)$/.exec(lines[index] ?? '')?.[1];
    if (info === undefined) continue;
    const end = lines.indexOf('```', index + 1);
    if (end === -1) throw new Error(`docs/identity.md has no end for the block at line ${index + 1}`);
    found.push({ name: MARKER.exec(lines[index - 1] ?? '')?.[1], info, line: index + 1, text: lines.slice(index + 1, end).join('\n') });
    index = end;
  }
  return found;
}

export function identityBlock(name: IdentityBlock): string {
  const found = fencedBlocks().filter((block) => block.name === name);
  if (found.length !== 1) throw new Error(`docs/identity.md has ${found.length} blocks named ${name}`);
  return found[0]?.text ?? '';
}
