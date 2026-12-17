// Local settings: where the agent CLIs live, the port, limits. Paths are
// auto-detected; put overrides in geotalk.config.json (see the example file).

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

export interface Config {
  port: number;
  claudePath: string | null;
  codexPath: string | null;
  /** Folder for conversation logs (one JSONL file per conversation). */
  runsDir: string;
  /** Agents run in empty folders under here, one per conversation and agent. */
  workRoot: string;
  turnTimeoutMs: number;
  maxTurnLimit: number;
  defaultTurnLimit: number;
}

export interface AgentInfo {
  kind: 'claude' | 'codex' | 'echo';
  label: string;
  path: string | null;
  version: string | null;
  available: boolean;
}

export const PROJECT_ROOT = join(import.meta.dirname, '..');

function onPath(names: string[]): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function newestCodexInAppFolder(): string | null {
  const base = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
  if (!existsSync(base)) return null;
  const found = readdirSync(base)
    .map((d) => join(base, d, 'codex.exe'))
    .filter((p) => existsSync(p))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return found[0] ?? null;
}

function detectClaude(): string | null {
  const local = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return onPath(process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']) ?? (existsSync(local) ? local : null);
}

function detectCodex(): string | null {
  return onPath(process.platform === 'win32' ? ['codex.exe', 'codex.cmd'] : ['codex']) ?? newestCodexInAppFolder();
}

/** Command-line overrides: `--port <n>` and `--runs <folder>` (handy for a second, separate board). */
function argOverrides(argv: string[]): Partial<Config> {
  const out: Partial<Config> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (argv[i] === '--runs' && argv[i + 1]) out.runsDir = argv[++i];
  }
  return out;
}

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const file = join(PROJECT_ROOT, 'geotalk.config.json');
  let overrides: Partial<Config> = {};
  if (existsSync(file)) {
    overrides = JSON.parse(readFileSync(file, 'utf8')) as Partial<Config>;
  }
  overrides = { ...overrides, ...argOverrides(argv) };
  return {
    port: overrides.port ?? 4317,
    claudePath: overrides.claudePath ?? detectClaude(),
    codexPath: overrides.codexPath ?? detectCodex(),
    runsDir: overrides.runsDir ?? join(PROJECT_ROOT, 'runs'),
    workRoot: overrides.workRoot ?? join(tmpdir(), 'geotalk-agents'),
    turnTimeoutMs: overrides.turnTimeoutMs ?? 10 * 60 * 1000,
    maxTurnLimit: overrides.maxTurnLimit ?? 30,
    defaultTurnLimit: overrides.defaultTurnLimit ?? 10,
  };
}

function versionOf(exe: string | null): string | null {
  if (!exe) return null;
  try {
    return execFileSync(exe, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true }).trim();
  } catch {
    return null;
  }
}

export function describeAgents(config: Config): AgentInfo[] {
  const claudeVersion = versionOf(config.claudePath);
  const codexVersion = versionOf(config.codexPath);
  return [
    { kind: 'claude', label: 'Claude Code', path: config.claudePath, version: claudeVersion, available: Boolean(config.claudePath && claudeVersion) },
    { kind: 'codex', label: 'Codex', path: config.codexPath, version: codexVersion, available: Boolean(config.codexPath && codexVersion) },
    { kind: 'echo', label: 'Echo (test, no tokens)', path: null, version: null, available: true },
  ];
}
