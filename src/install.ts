// Connect and Disconnect: adds or removes geotalk's entry in Claude Code's and
// Codex's own settings, by running each app's own command. The entry only says
// how to start src/mcp.ts; nothing is copied.
//
// The commands are fixed here and run without a shell. The only outside input
// is a folder, for connecting Claude Code in one project only.

import { execFile } from 'node:child_process';
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { RoomError } from './room.ts';
import type { AppKind } from './tools.ts';

/** The name of the entry in each app's settings. */
const NAME = 'geotalk';
/** Codex ends a tool call after this many seconds. Its default, 60, is too short for waiting in a room. */
const CODEX_TIMEOUT_SEC = 3600;
/** The longest wait the MCP program may use, a little under Codex's limit. */
const MAX_WAIT_SEC = 3500;
const TIMEOUT_LINE = `tool_timeout_sec = ${CODEX_TIMEOUT_SEC}`;

/** user = every project; local = one folder, for you only (Claude Code). */
export type Scope = 'user' | 'local';

export interface Place {
  scope: Scope;
  folder?: string;
  /** ready = starts this geotalk; different = points somewhere else, e.g. geotalk's folder moved. */
  state: 'ready' | 'different';
}

export interface Setup {
  app: AppKind;
  /** The app's command was found on this computer. */
  available: boolean;
  /** The settings file that Connect changes. */
  file: string;
  places: Place[];
  /** Why the state couldn't be read, if it couldn't. */
  error?: string;
}

export interface Target {
  scope: Scope;
  folder?: string;
}

export interface Preview {
  /** The commands, as you could type them in PowerShell. */
  commands: string[];
  file: string;
  /** For one folder: where the command runs. */
  folder?: string;
  /** A line added to the settings file besides what the command writes. */
  line?: string;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface InstallDeps {
  paths: Record<AppKind, string | null>;
  port: number;
  /** Node, and the program the entry starts. */
  node: string;
  script: string;
  claudeFile: string;
  codexFile: string;
  run: (exe: string, args: string[], cwd?: string) => Promise<RunResult>;
}

/** Runs a program directly, without a shell. Never throws: a failure to start is reported like any other. */
export function runCommand(exe: string, args: string[], cwd?: string): Promise<RunResult> {
  return new Promise((done) => {
    try {
      execFile(exe, args, { cwd, encoding: 'utf8', timeout: 30_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
        done({ code, stdout, stderr: stderr || (err && code === null ? err.message : '') });
      });
    } catch (err) {
      done({ code: null, stdout: '', stderr: err instanceof Error ? err.message : String(err) });
    }
  });
}

/** Each app's settings file, where the app itself would look for it. */
export function settingsFiles(env: NodeJS.ProcessEnv = process.env): { claudeFile: string; codexFile: string } {
  return {
    claudeFile: join(env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'),
    codexFile: join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'),
  };
}

/**
 * Whether this board may change the apps' settings. Each app uses one board at
 * a time, so the test board may only when both apps' settings folders are set
 * to other ones: otherwise Connect would move an app away from the main board.
 */
export const mayConnect = (testBoard: boolean, env: NodeJS.ProcessEnv = process.env): boolean => !testBoard || Boolean(env.CLAUDE_CONFIG_DIR && env.CODEX_HOME);

const psArg = (a: string) => (/^[\w./:\\=-]+$/.test(a) ? a : `'${a.replace(/'/g, "''")}'`);
const samePath = (a: unknown, b: string) =>
  typeof a === 'string' && (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/**
 * Adds the timeout line to geotalk's own section of Codex's config.toml and
 * leaves every other character as it was. Returns null if there is no such section.
 */
export function withTimeout(toml: string): string | null {
  const header = /^[ \t]*\[mcp_servers\.(?:geotalk|"geotalk"|'geotalk')\][ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/m.exec(toml);
  if (!header) return null;
  const start = header.index + header[0].length;
  const rest = toml.slice(start);
  const next = /^[ \t]*\[/m.exec(rest);
  const section = next ? rest.slice(0, next.index) : rest;
  const existing = /^[ \t]*tool_timeout_sec[ \t]*=[^\r\n]*/m.exec(section);
  if (existing) return toml.slice(0, start + existing.index) + TIMEOUT_LINE + toml.slice(start + existing.index + existing[0].length);
  const eol = toml.includes('\r\n') ? '\r\n' : '\n';
  const before = toml.slice(0, start);
  return (/\n$/.test(before) ? before : before + eol) + TIMEOUT_LINE + eol + rest;
}

export class Installer {
  private readonly d: InstallDeps;
  /** One change at a time: two at once could overwrite each other's settings. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: InstallDeps) {
    this.d = deps;
  }

  /** What the entry should start. */
  private entryArgs(app: AppKind): string[] {
    return [this.d.script, '--as', app, '--port', String(this.d.port), '--max-wait', String(MAX_WAIT_SEC)];
  }

  private matches(app: AppKind, command: unknown, args: unknown): boolean {
    const want = this.entryArgs(app);
    return (
      samePath(command, this.d.node) &&
      Array.isArray(args) &&
      args.length === want.length &&
      args.every((a, i) => (i === 0 ? samePath(a, want[0]) : a === want[i]))
    );
  }

  private file(app: AppKind): string {
    return app === 'claude' ? this.d.claudeFile : this.d.codexFile;
  }

  /** Whether each app has geotalk set up, and whether that entry still starts this geotalk. Changes nothing. */
  async status(app: AppKind): Promise<Setup> {
    const base: Setup = { app, available: this.d.paths[app] !== null, file: this.file(app), places: [] };
    try {
      return { ...base, places: app === 'claude' ? this.claudePlaces() : await this.codexPlaces() };
    } catch (err) {
      return { ...base, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Read from the file: `claude mcp list` would start every tool server you have, just to test it. */
  private claudePlaces(): Place[] {
    let raw: string;
    try {
      raw = readFileSync(this.d.claudeFile, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error("Claude Code's settings file couldn't be read.");
    }
    let data: any;
    try {
      data = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error("Claude Code's settings file isn't valid JSON right now.");
    }
    const places: Place[] = [];
    const add = (entry: any, where: Omit<Place, 'state'>) => {
      if (entry && typeof entry === 'object') places.push({ ...where, state: this.matches('claude', entry.command, entry.args) ? 'ready' : 'different' });
    };
    add(data?.mcpServers?.[NAME], { scope: 'user' });
    for (const [folder, project] of Object.entries<any>(data?.projects ?? {})) add(project?.mcpServers?.[NAME], { scope: 'local', folder });
    return places;
  }

  private async codexPlaces(): Promise<Place[]> {
    const exe = this.d.paths.codex;
    if (!exe) return [];
    const r = await this.d.run(exe, ['mcp', 'get', NAME, '--json']);
    if (r.code !== 0) {
      if (/no mcp server named/i.test(r.stderr + r.stdout)) return [];
      throw new Error(`Codex couldn't say whether geotalk is set up: ${short(r)}`);
    }
    let entry: any;
    try {
      entry = JSON.parse(r.stdout);
    } catch {
      throw new Error("Codex's answer about geotalk wasn't in the expected form.");
    }
    const ready = entry?.enabled !== false && this.matches('codex', entry?.transport?.command, entry?.transport?.args) && Number(entry?.tool_timeout_sec) >= CODEX_TIMEOUT_SEC;
    return [{ scope: 'user', state: ready ? 'ready' : 'different' }];
  }

  /** Checks where to connect. The folder is the only thing the page can choose. */
  private check(app: AppKind, target: Target, mustExist = true): { exe: string; scope: Scope; folder?: string } {
    const exe = this.d.paths[app];
    if (!exe) throw new RoomError('conflict', `${app === 'claude' ? 'Claude Code' : 'Codex'} was not found on this computer.`);
    if (target.scope !== 'user' && target.scope !== 'local') throw new RoomError('invalid', 'Choose all projects or one folder.');
    if (target.scope === 'user') return { exe, scope: 'user' };
    if (app === 'codex') throw new RoomError('invalid', "Codex's command can only connect geotalk for all projects.");
    const folder = target.folder;
    if (typeof folder !== 'string' || !folder.trim()) throw new RoomError('invalid', 'Give the folder.');
    if (folder.includes('\u0000') || folder.length > 500 || !isAbsolute(folder.trim())) throw new RoomError('invalid', 'Give the full path of the folder, for example C:\\Projects\\game.');
    const full = resolve(folder.trim());
    if (mustExist && !statSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new RoomError('invalid', `There is no folder at ${full}.`);
    return { exe, scope: 'local', folder: full };
  }

  private addArgs(app: AppKind, scope: Scope): string[] {
    const start = ['--', this.d.node, ...this.entryArgs(app)];
    return app === 'claude' ? ['mcp', 'add', '--scope', scope, NAME, ...start] : ['mcp', 'add', NAME, ...start];
  }

  private removeArgs(app: AppKind, scope: Scope): string[] {
    return app === 'claude' ? ['mcp', 'remove', '--scope', scope, NAME] : ['mcp', 'remove', NAME];
  }

  /** Exactly what Connect or Disconnect would do. Changes nothing. */
  preview(app: AppKind, action: 'connect' | 'disconnect', target: Target): Preview {
    const { exe, scope, folder } = this.check(app, target);
    const args = action === 'connect' ? this.addArgs(app, scope) : this.removeArgs(app, scope);
    return {
      commands: [`& ${[`'${exe.replace(/'/g, "''")}'`, ...args.map((a) => (a === '--' ? "'--'" : psArg(a)))].join(' ')}`],
      file: this.file(app),
      ...(folder ? { folder } : {}),
      ...(app === 'codex' && action === 'connect' ? { line: TIMEOUT_LINE } : {}),
    };
  }

  connect(app: AppKind, target: Target): Promise<Setup> {
    return this.inTurn(async () => {
      const { exe, scope, folder } = this.check(app, target);
      const before = await this.status(app);
      if (before.error) throw new RoomError('conflict', before.error);
      // `claude mcp add` refuses to replace an entry, so an outdated one goes first.
      if (before.places.some((p) => p.scope === scope && (scope === 'user' || samePath(p.folder, folder as string)))) {
        await this.must(app, exe, this.removeArgs(app, scope), folder);
      }
      await this.must(app, exe, this.addArgs(app, scope), folder);
      if (app === 'codex') {
        try {
          this.setCodexTimeout();
        } catch (err) {
          // Without the longer limit, Codex would cut every wait off. Better no entry than a broken one.
          await this.d.run(exe, this.removeArgs(app, scope));
          throw new RoomError('conflict', `Codex wasn't connected: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const after = await this.status(app);
      if (!after.places.some((p) => p.scope === scope && p.state === 'ready')) {
        throw new RoomError('conflict', `The command ran, but ${this.file(app)} doesn't show the entry geotalk expected.${after.error ? ` ${after.error}` : ''}`);
      }
      return after;
    });
  }

  disconnect(app: AppKind, target: Target): Promise<Setup> {
    return this.inTurn(async () => {
      const { exe, scope, folder } = this.check(app, target);
      await this.must(app, exe, this.removeArgs(app, scope), folder);
      return this.status(app);
    });
  }

  private setCodexTimeout(): void {
    const file = this.d.codexFile;
    const changed = withTimeout(readFileSync(file, 'utf8'));
    if (changed === null) throw new Error(`geotalk's section wasn't found in ${file}.`);
    // Written beside the file and moved into place, so the settings are never half-written.
    const temp = `${file}.geotalk-tmp`;
    writeFileSync(temp, changed, 'utf8');
    renameSync(temp, file);
  }

  private async must(app: AppKind, exe: string, args: string[], cwd?: string): Promise<void> {
    const r = await this.d.run(exe, args, cwd);
    if (r.code === 0) return;
    throw new RoomError('conflict', `${app === 'claude' ? 'Claude Code' : 'Codex'} refused the change: ${short(r)}`);
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }
}

function short(r: RunResult): string {
  const text = (r.stderr || r.stdout).trim().split(/\r?\n/).slice(0, 4).join(' ');
  return text.slice(0, 400) || `it ended with code ${r.code}.`;
}
