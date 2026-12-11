import { readPack, runVerifyPackCommand, zipChunks, type ZipEntry } from '@neburyx/ee-evidence';

interface Verdict {
  readonly exit: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Checks pack bytes with the key text the way the command line does: through `runVerifyPackCommand`, the two files held in memory. */
export type RunVerifier = (pack: Uint8Array, publicKeyPem: string) => Promise<Verdict>;

export const runVerifier: RunVerifier = async (pack, publicKeyPem) => {
  const files = new Map<string, Uint8Array>([
    ['pack.zip', pack],
    ['key.pem', Buffer.from(publicKeyPem)],
  ]);
  let stdout = '';
  let stderr = '';
  const exit = await runVerifyPackCommand(['pack.zip', '--public-key', 'key.pem'], { stdout: { write: (text) => (stdout += text) }, stderr: { write: (text) => (stderr += text) } }, (path) => {
    const bytes = files.get(path);
    return bytes === undefined ? Promise.reject(new Error('no such file')) : Promise.resolve(bytes);
  });
  return { exit, stdout, stderr };
};

export const filesOf = (pack: Uint8Array): ZipEntry[] => [...readPack(pack).files];

export const textOf = (pack: Uint8Array, name: string): string => Buffer.from(filesOf(pack).find((file) => file.name === name)?.bytes ?? '').toString('utf8');

export const zipped = (entries: readonly ZipEntry[]): Uint8Array => Buffer.concat(zipChunks(entries));

/** Why a verifier does not do what an end-to-end check needs: an empty list means it passes the untouched pack with its hash and fails the same pack with one byte of a file changed. */
export async function endToEndProblems(run: RunVerifier, pack: Uint8Array, publicKeyPem: string, packSha256: string): Promise<string[]> {
  const problems: string[] = [];
  const untouched = await run(pack, publicKeyPem);
  if (untouched.exit !== 0) problems.push('the untouched pack does not exit 0');
  if (!untouched.stdout.startsWith('PASS')) problems.push('the untouched pack is not reported as passed');
  if (!untouched.stdout.includes(packSha256)) problems.push('the report does not carry the pack hash of the answer');
  const changed = zipped(filesOf(pack).map((file) => (file.name === 'elements.jsonl' ? { name: file.name, bytes: Buffer.concat([file.bytes, Buffer.from(' ')]) } : file)));
  const damaged = await run(changed, publicKeyPem);
  if (damaged.exit !== 1) problems.push('a changed file does not exit 1');
  if (damaged.stdout.startsWith('PASS')) problems.push('a changed file is reported as passed');
  return problems;
}
