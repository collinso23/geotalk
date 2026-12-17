// Agent adapters: each one runs a coding-agent CLI headlessly for one turn and
// returns its reply. Sessions are resumed between turns, so each agent keeps its
// own memory of the conversation; GeoTalk only sends what is new to it.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export type AgentKind = 'claude' | 'codex' | 'echo';

export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Claude Code reports a cost at API prices even on a subscription. */
  costUsd?: number;
}

export interface TurnResult {
  text: string;
  usage?: Usage;
  model?: string;
  sessionId?: string;
  argv: string[];
  rawLines: string[];
  stderr: string;
  durationMs: number;
}

export interface Agent {
  readonly kind: AgentKind;
  send(input: string, signal: AbortSignal): Promise<TurnResult>;
}

export interface FailureDetail {
  argv: string[];
  rawLines: string[];
  stderr: string;
  durationMs: number;
}

export class AgentError extends Error {
  readonly detail: FailureDetail;
  constructor(message: string, detail: FailureDetail) {
    super(message);
    this.name = 'AgentError';
    this.detail = detail;
  }
}

export class AbortedError extends Error {
  constructor() {
    super('Turn aborted.');
    this.name = 'AbortedError';
  }
}

// ---------------------------------------------------------------------------
// Process runner

interface ProcResult {
  code: number | null;
  lines: string[];
  stderr: string;
  durationMs: number;
}

const STDERR_CAP = 20_000;

export function runProcess(
  exe: string,
  argv: string[],
  input: string,
  cwd: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const lines: string[] = [];
    let stderr = '';
    let pending = '';
    let aborted = false;
    let timedOut = false;
    const detail = (): FailureDetail => ({ argv, rawLines: lines, stderr, durationMs: Date.now() - started });

    if (signal.aborted) {
      reject(new AbortedError());
      return;
    }

    const child = spawn(exe, argv, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

    const onAbort = () => {
      aborted = true;
      child.kill();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      pending += chunk;
      const parts = pending.split(/\r?\n/);
      pending = parts.pop() ?? '';
      for (const p of parts) if (p.trim()) lines.push(p);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < STDERR_CAP) stderr += chunk.slice(0, STDERR_CAP - stderr.length);
    });
    child.stdin.on('error', () => {
      /* the process may exit before reading stdin; the close handler reports it */
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(new AgentError(`Could not start ${exe}: ${err.message}`, detail()));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (pending.trim()) lines.push(pending);
      if (aborted) return reject(new AbortedError());
      if (timedOut) return reject(new AgentError(`No reply within ${Math.round(timeoutMs / 1000)} s; the process was stopped.`, detail()));
      resolve({ code, lines, stderr, durationMs: Date.now() - started });
    });

    child.stdin.end(input, 'utf8');
  });
}

function parseJsonLines(lines: string[]): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const line of lines) {
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object') out.push(value);
    } catch {
      /* non-JSON output is kept in rawLines for the log */
    }
  }
  return out;
}

function tail(text: string, n = 400): string {
  const t = text.trim();
  return t.length > n ? '…' + t.slice(-n) : t;
}

// ---------------------------------------------------------------------------
// Claude Code: `claude -p` with stream-json output, all built-in tools off,
// no MCP servers. First turn fixes the session id; later turns resume it.

/** Flags that make Claude Code talk-only. Recorded in every run log. */
export const CLAUDE_TALK_ONLY_ARGS = ['--tools', '', '--strict-mcp-config'];

export class ClaudeAgent implements Agent {
  readonly kind = 'claude' as const;
  private sessionId: string | undefined;
  private started = false;
  private readonly exe: string;
  private readonly cwd: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  /** Pass `sessionId` to continue a session started earlier (e.g. before a server restart). */
  constructor(exe: string, cwd: string, model: string, timeoutMs: number, sessionId?: string) {
    this.exe = exe;
    this.cwd = cwd;
    this.model = model;
    this.timeoutMs = timeoutMs;
    if (sessionId) {
      this.sessionId = sessionId;
      this.started = true;
    }
  }

  async send(input: string, signal: AbortSignal): Promise<TurnResult> {
    const argv = ['-p', '--output-format', 'stream-json', '--verbose', ...CLAUDE_TALK_ONLY_ARGS];
    if (this.model) argv.push('--model', this.model);
    if (!this.started) {
      this.sessionId = randomUUID();
      argv.push('--session-id', this.sessionId);
    } else {
      argv.push('--resume', this.sessionId as string);
    }

    const r = await runProcess(this.exe, argv, input, this.cwd, signal, this.timeoutMs);
    const detail: FailureDetail = { argv, rawLines: r.lines, stderr: r.stderr, durationMs: r.durationMs };
    const parsed = parseClaudeOutput(r.lines, r.code, r.stderr);
    if ('error' in parsed) throw new AgentError(parsed.error, detail);
    this.started = true;
    return { ...parsed, sessionId: this.sessionId, argv, rawLines: r.lines, stderr: r.stderr, durationMs: r.durationMs };
  }
}

type Parsed = { text: string; usage?: Usage; model?: string } | { error: string };

/** Reads `claude -p --output-format stream-json` output. */
export function parseClaudeOutput(lines: string[], code: number | null, stderr: string): Parsed {
  let model: string | undefined;
  let result: Record<string, any> | undefined;
  for (const ev of parseJsonLines(lines)) {
    if (ev.type === 'system' && ev.subtype === 'init' && typeof ev.model === 'string') model = ev.model;
    if (ev.type === 'result') result = ev;
  }
  if (!result) return { error: `Claude Code exited (code ${code}) without a result. ${tail(stderr)}`.trim() };
  if (result.is_error) return { error: `Claude Code reported an error: ${String(result.result ?? result.subtype ?? 'unknown')}` };
  const u = result.usage ?? {};
  const cacheRead = Number(u.cache_read_input_tokens ?? 0);
  return {
    text: String(result.result ?? ''),
    model,
    usage: {
      inputTokens: Number(u.input_tokens ?? 0) + cacheRead + Number(u.cache_creation_input_tokens ?? 0),
      cachedInputTokens: cacheRead,
      outputTokens: Number(u.output_tokens ?? 0),
      costUsd: typeof result.total_cost_usd === 'number' ? result.total_cost_usd : undefined,
    },
  };
}

// ---------------------------------------------------------------------------
// Codex: `codex exec --json`, read-only sandbox, web search and tool features
// off, and the user's config.toml not loaded. First turn starts a thread;
// later turns use `codex exec resume <id>`.

const CODEX_FEATURES_OFF = [
  'shell_tool',
  'unified_exec',
  'multi_agent',
  'view_image',
  'image_generation',
  'browser_use',
  'computer_use',
  'apps',
  'plugins',
  'sleep_tool',
  'goals',
];

/**
 * Flags that make Codex as close to talk-only as it allows. Recorded in every run log.
 *
 * `--ignore-user-config` skips `%USERPROFILE%\.codex\config.toml`; sign-in still works.
 * That file is where the Codex desktop app adds its tool servers (a JavaScript
 * runner, `node_repl`) and plugins (browser, computer use), and the feature
 * switches below don't turn those off. It also holds your default model, so a
 * blank model means Codex's built-in default here, not the one in that file.
 *
 * `agents.enabled=false` removes the subagent tools (spawn_agent and the rest),
 * which recent models get regardless of the feature switches.
 *
 * What Codex 0.178 still gives the model, because its model catalog decides it:
 * `exec`, a JavaScript runner in an isolated V8 with no files or network, which
 * can call apply_patch (refused in the read-only sandbox), the clock and
 * ask-the-user tools. To list them without a model call: `codex debug prompt-input`
 * with these -c flags and CODEX_HOME set to an empty folder (that command doesn't
 * take --ignore-user-config).
 */
export const CODEX_TALK_ONLY_ARGS = [
  '--ignore-user-config',
  '-c', 'sandbox_mode="read-only"',
  '-c', 'web_search="disabled"',
  '-c', 'agents.enabled=false',
  ...CODEX_FEATURES_OFF.flatMap((f) => ['-c', `features.${f}=false`]),
];

export class CodexAgent implements Agent {
  readonly kind = 'codex' as const;
  private threadId: string | undefined;
  private readonly exe: string;
  private readonly cwd: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  /** Pass `threadId` to continue a thread started earlier (e.g. before a server restart). */
  constructor(exe: string, cwd: string, model: string, timeoutMs: number, threadId?: string) {
    this.exe = exe;
    this.cwd = cwd;
    this.model = model;
    this.timeoutMs = timeoutMs;
    this.threadId = threadId || undefined;
  }

  async send(input: string, signal: AbortSignal): Promise<TurnResult> {
    const common = ['--json', '--skip-git-repo-check', ...CODEX_TALK_ONLY_ARGS];
    if (this.model) common.push('-m', this.model);
    const argv = this.threadId ? ['exec', 'resume', this.threadId, ...common, '-'] : ['exec', ...common, '-'];

    const r = await runProcess(this.exe, argv, input, this.cwd, signal, this.timeoutMs);
    const detail: FailureDetail = { argv, rawLines: r.lines, stderr: r.stderr, durationMs: r.durationMs };
    const parsed = parseCodexOutput(r.lines, r.code, r.stderr);
    if (parsed.threadId) this.threadId = parsed.threadId;
    if ('error' in parsed) throw new AgentError(parsed.error, detail);
    return { ...parsed, sessionId: this.threadId, argv, rawLines: r.lines, stderr: r.stderr, durationMs: r.durationMs };
  }
}

/** Reads `codex exec --json` output. */
export function parseCodexOutput(lines: string[], code: number | null, stderr: string): Parsed & { threadId?: string } {
  const texts: string[] = [];
  let threadId: string | undefined;
  let usage: Usage | undefined;
  let failure: string | undefined;
  for (const ev of parseJsonLines(lines)) {
    if (ev.type === 'thread.started' && typeof ev.thread_id === 'string') threadId = ev.thread_id;
    else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string') texts.push(ev.item.text);
    else if (ev.type === 'turn.completed' && ev.usage) {
      usage = {
        inputTokens: Number(ev.usage.input_tokens ?? 0),
        cachedInputTokens: Number(ev.usage.cached_input_tokens ?? 0),
        outputTokens: Number(ev.usage.output_tokens ?? 0) + Number(ev.usage.reasoning_output_tokens ?? 0),
      };
    } else if (ev.type === 'turn.failed') failure = String(ev.error?.message ?? 'turn failed');
    else if (ev.type === 'error') failure = String(ev.message ?? 'error');
  }
  if (failure) return { error: `Codex reported an error: ${failure}`, threadId };
  if (texts.length === 0) return { error: `Codex exited (code ${code}) without a reply. ${tail(stderr)}`.trim(), threadId };
  return { text: texts.join('\n\n'), usage, threadId };
}

// ---------------------------------------------------------------------------
// Echo: no process and no tokens. For trying the board's controls.

export class EchoAgent implements Agent {
  readonly kind = 'echo' as const;
  private turn = 0;
  private readonly delayMs: number;

  constructor(delayMs = 900) {
    this.delayMs = delayMs;
  }

  async send(input: string, signal: AbortSignal): Promise<TurnResult> {
    const started = Date.now();
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new AbortedError());
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, this.delayMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new AbortedError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    this.turn += 1;
    const lastLine = input.trim().split(/\r?\n/).pop() ?? '';
    return {
      text: `Echo turn ${this.turn}: I received ${input.length} characters. The last line was: "${lastLine}"`,
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      model: 'echo',
      argv: [],
      rawLines: [],
      stderr: '',
      durationMs: Date.now() - started,
    };
  }
}
