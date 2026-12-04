import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export interface BuildResult {
  readonly code: number;
  readonly log: string;
}

/** A Docker client configuration folder with no credentials: only the name of the current context, the context metadata and the plugin links the build command needs. */
export function cleanDockerConfig(): string {
  const source = process.env['DOCKER_CONFIG'] ?? join(homedir(), '.docker');
  const folder = mkdtempSync(join(tmpdir(), 'image-docker-config-'));
  const context = execFileSync('docker', ['context', 'show'], { encoding: 'utf8' }).trim();
  writeFileSync(join(folder, 'config.json'), JSON.stringify(context === 'default' ? {} : { currentContext: context }));
  if (existsSync(join(source, 'contexts'))) cpSync(join(source, 'contexts'), join(folder, 'contexts'), { recursive: true });
  if (existsSync(join(source, 'cli-plugins'))) symlinkSync(join(source, 'cli-plugins'), join(folder, 'cli-plugins'));
  return folder;
}

/** Copies the files `git ls-files` lists in `repository`, and the named new files, into a new folder: a build context that holds nothing untracked unless it is named. */
export function scratchContext(repository: string, named: readonly string[]): string {
  const folder = mkdtempSync(join(tmpdir(), 'image-context-'));
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repository, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter((file) => file !== '');
  for (const file of new Set([...tracked, ...named])) {
    if (!existsSync(join(repository, file))) continue;
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    cpSync(join(repository, file), join(folder, file));
  }
  return folder;
}

/** Builds the image of the context with no cache and plain progress, no ssh and no secret, and returns the exit status and the whole log (also kept in `logFile`). */
export function buildCaptured(options: { readonly context: string; readonly tag: string; readonly dockerConfig: string; readonly logFile: string; readonly extraArgs?: readonly string[]; readonly builder?: string }): Promise<BuildResult> {
  const args = ['build', ...(options.builder === undefined ? [] : ['--builder', options.builder]), '--no-cache', '--progress=plain', ...(options.extraArgs ?? []), '-f', join(options.context, 'deploy/docker/Dockerfile'), '-t', options.tag, options.context];
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const child = spawn('docker', args, { env: { ...process.env, DOCKER_CONFIG: options.dockerConfig }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      const log = Buffer.concat(chunks).toString('utf8');
      writeFileSync(options.logFile, log);
      resolve({ code: code ?? 1, log });
    });
  });
}

/** The step line of the log that runs `command`, and whether the build reports that step as cached. */
export function stepOf(log: string, command: string): { readonly found: boolean; readonly cached: boolean; readonly done: boolean } {
  const match = new RegExp(`^#(\\d+) \\[[^\\]]*\\] RUN ${command.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'mu').exec(log);
  if (match === null) return { found: false, cached: false, done: false };
  const id = match[1] ?? '';
  return { found: true, cached: new RegExp(`^#${id} CACHED$`, 'mu').test(log), done: new RegExp(`^#${id} DONE `, 'mu').test(log) };
}
