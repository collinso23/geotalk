// Local settings: where the agent CLIs live, the port, limits. Paths are
// auto-detected; put overrides in geotalk.config.json (see the example file).

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export interface Config {
  /** Started with --test: the board for trying changes. It works like the main one; only its name, port and folder differ. Never read from the file. */
  testBoard: boolean;
  port: number;
  claudePath: string | null;
  codexPath: string | null;
  /** How codexPath was chosen: every Codex found and the version it reported. Set at startup, never read from the file. */
  codexSearch: CodexSearch;
  /** Folder for conversation logs (one JSONL file per conversation). */
  runsDir: string;
  /** Agents run in empty folders under here, one per conversation and agent. */
  workRoot: string;
  turnTimeoutMs: number;
  defaultTurnLimit: number;
}

export interface AgentInfo {
  kind: 'claude' | 'codex' | 'echo';
  label: string;
  path: string | null;
  version: string | null;
  available: boolean;
  /** Why it isn't available, in plain words. */
  problem?: string;
  /** Something to know about it although it works, in plain words. */
  warning?: string;
  /** Where the path came from, in plain words (Codex only for now). */
  from?: string;
  /** Models to offer in the page's menu, best first. Empty: none known (you can still type a name). */
  models: ModelOption[];
  /** Where that list came from, in plain words. */
  modelsFrom?: string;
}

/** One model in the page's menu. `id` is passed to the CLI exactly as written. */
export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  /** Why geotalk doesn't run it, although the agent itself is available. */
  problem?: string;
}

/**
 * Claude Code has no command that lists models. These are the aliases
 * `claude --help` names (plus haiku, checked by hand on 2.1.340); each one
 * means the latest model of that family. A full name such as claude-opus-5-5
 * still works through "Other".
 */
export const CLAUDE_MODELS: ModelOption[] = [
  { id: 'fable', label: 'Fable (latest)' },
  { id: 'opus', label: 'Opus (latest)' },
  { id: 'sonnet', label: 'Sonnet (latest)' },
  { id: 'haiku', label: 'Haiku (latest)' },
];

/**
 * Reads the JSON that `codex debug models` prints: the models Codex shows in
 * its own picker (visibility "list"), in its order. Codex model names are
 * exact and case sensitive (gpt-6-luna works; GPT-6-Luna and luna don't).
 */
export function parseCodexModels(json: string): ModelOption[] {
  const data = JSON.parse(json) as { models?: unknown };
  if (!Array.isArray(data.models)) return [];
  return data.models
    .filter((m): m is { slug: string; display_name?: unknown; description?: unknown; visibility?: unknown; priority?: unknown } =>
      typeof m?.slug === 'string' && m.visibility === 'list',
    )
    .sort((a, b) => Number(a.priority ?? Infinity) - Number(b.priority ?? Infinity))
    .map((m) => ({
      id: m.slug,
      label: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug,
      ...(typeof m.description === 'string' && m.description ? { description: m.description } : {}),
    }));
}

/** Asks Codex for its model list. Makes no model call. An empty list if it fails. */
function codexModels(exe: string | null): ModelOption[] {
  if (!exe) return [];
  try {
    return parseCodexModels(execFileSync(exe, ['debug', 'models'], { encoding: 'utf8', timeout: 20_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }));
  } catch {
    return [];
  }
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

function detectClaude(): string | null {
  const local = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return onPath(process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']) ?? (existsSync(local) ? local : null);
}

// ---- finding Codex ----------------------------------------------------------
//
// The Codex desktop app is a Microsoft Store package. Its CLI sits in a
// protected folder whose name changes with every update, so we ask Windows
// where the package is at each start. Older installs left builds in
// %LOCALAPPDATA%\OpenAI\Codex\bin\<hash>\, and a codex on PATH may exist too.

export type CodexSource = 'config' | 'store' | 'path' | 'app-folder';

export interface CodexCandidate {
  path: string;
  source: CodexSource;
  /** What `codex --version` printed, or null if it didn't run. */
  version: string | null;
}

export interface CodexSearch {
  /** The one geotalk runs, or null if none was found or none ran. */
  chosen: CodexCandidate | null;
  /** Everything checked, in the order checked: store app, PATH, older app folder (or only the config file's path). */
  candidates: CodexCandidate[];
}

/** What the search needs from the machine. Tests pass fakes; `machineLookup` is the real one. */
export interface CodexLookup {
  storeApp(): string[];
  onPath(): string[];
  appFolder(): string[];
  version(exe: string): string | null;
}

export const CODEX_FROM: Record<CodexSource, string> = {
  config: 'geotalk.config.json',
  store: 'the Codex Store app',
  path: 'PATH',
  'app-folder': 'the older Codex app folder',
};

/**
 * Picks the Codex to run. A path from geotalk.config.json is used as is, and
 * nothing else is searched. Otherwise the Store app's copy wins; if it is
 * missing or doesn't run, the newest version on PATH or in the older app
 * folder is used. Only copies whose `--version` ran are chosen.
 */
export function findCodex(configPath: string | null | undefined, look: CodexLookup): CodexSearch {
  if (configPath) {
    const only: CodexCandidate = { path: configPath, source: 'config', version: look.version(configPath) };
    return { chosen: only, candidates: [only] };
  }
  const seen = new Set<string>();
  const candidates: CodexCandidate[] = [];
  const add = (paths: string[], source: CodexSource) => {
    for (const p of paths) {
      const key = process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({ path: p, source, version: look.version(p) });
    }
  };
  add(look.storeApp(), 'store');
  add(look.onPath(), 'path');
  add(look.appFolder(), 'app-folder');

  const ran = candidates.filter((c) => c.version !== null);
  const store = ran.filter((c) => c.source === 'store');
  const pool = store.length > 0 ? store : ran;
  // Newest first. The sort is stable, so on a tie the earlier-checked one stays first.
  const chosen = [...pool].sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
  return { chosen, candidates };
}

/** Reads "codex-cli 0.178.0-alpha.5" as [0, 178, 0] plus the pre-release part ["alpha", "5"]. */
function parseVersion(text: string | null): { nums: number[]; pre: string[] } | null {
  const m = /(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?/.exec(text ?? '');
  if (!m) return null;
  return { nums: m[1].split('.').map(Number), pre: m[2] ? m[2].split('.') : [] };
}

/**
 * Orders version texts like semantic versions: number by number, and a release
 * after its pre-releases (0.178.0-alpha.5 < 0.178.0). Text with no version in
 * it sorts first. Returns <0, 0 or >0.
 */
export function compareVersions(a: string | null, b: string | null): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return (va ? 1 : 0) - (vb ? 1 : 0);
  for (let i = 0; i < Math.max(va.nums.length, vb.nums.length); i++) {
    const d = (va.nums[i] ?? 0) - (vb.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (va.pre.length === 0 || vb.pre.length === 0) return vb.pre.length - va.pre.length;
  for (let i = 0; i < Math.max(va.pre.length, vb.pre.length); i++) {
    const x = va.pre[i];
    const y = vb.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn && Number(x) !== Number(y)) return Number(x) - Number(y);
    if (xn !== yn) return xn ? -1 : 1;
    if (!xn && x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Install folders of the Codex Store app, from Windows. Empty if it isn't installed, or PowerShell fails or is slow. */
function codexStoreFolders(): string[] {
  if (process.platform !== 'win32') return [];
  const ps = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | ForEach-Object { $_.InstallLocation }';
  try {
    const out = execFileSync(existsSync(ps) ? ps : 'powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function codexAppFolderBuilds(): string[] {
  const base = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
  try {
    return readdirSync(base).map((d) => join(base, d, 'codex.exe')).filter((p) => existsSync(p));
  } catch {
    return [];
  }
}

export const machineLookup: CodexLookup = {
  storeApp: () => codexStoreFolders().map((dir) => join(dir, 'app', 'resources', 'codex.exe')).filter((p) => existsSync(p)),
  onPath: () => {
    const found = onPath(process.platform === 'win32' ? ['codex.exe', 'codex.cmd'] : ['codex']);
    return found ? [found] : [];
  },
  appFolder: codexAppFolderBuilds,
  version: (exe) => versionOf(exe),
};

/** What geotalk.config.json and the command line may set. */
type Overrides = Partial<Omit<Config, 'codexSearch' | 'testBoard'>>;

/**
 * Command-line overrides: `--port <n>` and `--runs <folder>`. `--test` is the test
 * board: its own port and runs folder, unless those are given too.
 */
export function argOverrides(argv: string[]): Overrides {
  const out: Overrides = argv.includes('--test') ? { port: 4318, runsDir: join(PROJECT_ROOT, 'runs', 'test-board') } : {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (argv[i] === '--runs' && argv[i + 1]) out.runsDir = argv[++i];
  }
  return out;
}

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const file = join(PROJECT_ROOT, 'geotalk.config.json');
  let overrides: Overrides = {};
  if (existsSync(file)) {
    overrides = JSON.parse(readFileSync(file, 'utf8')) as Overrides;
  }
  overrides = { ...overrides, ...argOverrides(argv) };
  const codexSearch = findCodex(overrides.codexPath, machineLookup);
  return {
    testBoard: argv.includes('--test'),
    port: overrides.port ?? 4317,
    claudePath: overrides.claudePath ?? detectClaude(),
    codexPath: codexSearch.chosen?.path ?? null,
    codexSearch,
    runsDir: overrides.runsDir ?? join(PROJECT_ROOT, 'runs'),
    workRoot: overrides.workRoot ?? join(tmpdir(), 'geotalk-agents'),
    turnTimeoutMs: overrides.turnTimeoutMs ?? 10 * 60 * 1000,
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

/** Codex reads your own instructions from here, and no option leaves them out. Looked up each time: you may add the file later. */
function codexInstructions(): string | undefined {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  const file = ['AGENTS.override.md', 'AGENTS.md'].map((name) => join(home, name)).find((f) => existsSync(f));
  return file && `Codex agents also read your own instructions in ${file}. Geotalk can't leave them out.`;
}

const whyNot = (label: string, path: string | null, version: string | null) =>
  !path ? { problem: `${label} was not found on this machine.` } : !version ? { problem: `${label} was found, but it didn't run (${path}).` } : {};

export function describeAgents(config: Config): AgentInfo[] {
  const claudeVersion = versionOf(config.claudePath);
  const codex = config.codexSearch.chosen; // its version was read while searching
  const codexAvailable = Boolean(config.codexPath && codex?.version);
  return [
    {
      kind: 'claude',
      label: 'Claude Code',
      path: config.claudePath,
      version: claudeVersion,
      available: Boolean(config.claudePath && claudeVersion),
      ...whyNot('Claude Code', config.claudePath, claudeVersion),
      models: CLAUDE_MODELS.map((m) => ({ ...m })),
      modelsFrom: 'the aliases claude --help names',
    },
    {
      kind: 'codex',
      label: 'Codex',
      path: config.codexPath,
      version: codex?.version ?? null,
      available: codexAvailable,
      ...whyNot('Codex', config.codexPath, codex?.version ?? null),
      get warning() {
        return codexInstructions();
      },
      ...(codex ? { from: CODEX_FROM[codex.source] } : {}),
      models: codexAvailable ? codexModels(config.codexPath) : [],
      modelsFrom: 'codex debug models, at startup',
    },
    { kind: 'echo', label: 'Echo (test, no tokens)', path: null, version: null, available: true, models: [] },
  ];
}
