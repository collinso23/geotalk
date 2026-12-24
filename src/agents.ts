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

/** A tool call seen in the CLI's own output, not the model's description of one. */
export interface ToolCall {
  name: string;
  /** Its arguments or command, shortened. */
  input?: string;
  /** What came back, shortened. */
  output?: string;
  /** Set when the call failed or was refused. */
  error?: string;
}

/** Tool activity in one turn, read from the CLI's output stream (rule 4: observed, not claimed). */
export interface ToolActivity {
  /** The tools the CLI says the model had this turn. Only Claude Code reports this; undefined means not reported. */
  available?: string[];
  calls: ToolCall[];
}

export interface TurnResult {
  text: string;
  /** This turn's tokens. */
  usage?: Usage;
  /** Codex only: the running totals for its thread, as Codex reports them. Logged so a restart can carry on from them. */
  usageTotals?: Usage;
  tools?: ToolActivity;
  model?: string;
  sessionId?: string;
  argv: string[];
  rawLines: string[];
  stderr: string;
  durationMs: number;
}

/** What the log says about an agent's CLI session, for continuing it (e.g. after a server restart). */
export interface AgentResume {
  /** Claude session id or Codex thread id. */
  sessionId: string;
  /** What the CLI reported after the session's last completed turn (Codex: its running totals). */
  usageTotals?: Usage;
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

const TOOL_TEXT_CAP = 2000;

/** A tool's input or output as short text: strings as they are, content blocks by their text, anything else as JSON. */
function toolText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  let text: string;
  if (typeof value === 'string') text = value;
  else if (Array.isArray(value) && value.every((c) => c && typeof c === 'object' && typeof c.text === 'string')) {
    text = value.map((c) => c.text).join('\n');
  } else text = JSON.stringify(value);
  return text.length > TOOL_TEXT_CAP ? `${text.slice(0, TOOL_TEXT_CAP)}… (${text.length - TOOL_TEXT_CAP} more characters in the log)` : text;
}

/** Leaves out fields that have no value, so the log and the page only show what was seen. */
function toolCall(name: string, fields: Omit<ToolCall, 'name'>): ToolCall {
  const call: ToolCall = { name };
  for (const key of ['input', 'output', 'error'] as const) if (fields[key] !== undefined) call[key] = fields[key];
  return call;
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

  /** Pass `resume` to continue a session started earlier (e.g. before a server restart). */
  constructor(exe: string, cwd: string, model: string, timeoutMs: number, resume?: AgentResume) {
    this.exe = exe;
    this.cwd = cwd;
    this.model = model;
    this.timeoutMs = timeoutMs;
    if (resume?.sessionId) {
      this.sessionId = resume.sessionId;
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

type Parsed = { text: string; usage?: Usage; model?: string; tools: ToolActivity } | { error: string };

/** Reads `claude -p --output-format stream-json` output. */
export function parseClaudeOutput(lines: string[], code: number | null, stderr: string): Parsed {
  let model: string | undefined;
  let result: Record<string, any> | undefined;
  let available: string[] | undefined;
  const calls: ToolCall[] = [];
  const callsById = new Map<string, ToolCall>();
  for (const ev of parseJsonLines(lines)) {
    if (ev.type === 'system' && ev.subtype === 'init') {
      if (typeof ev.model === 'string') model = ev.model;
      if (Array.isArray(ev.tools)) available = ev.tools.map(String);
    }
    const content: unknown[] = Array.isArray(ev.message?.content) ? ev.message.content : [];
    for (const c of content as Record<string, any>[]) {
      if (ev.type === 'assistant' && (c?.type === 'tool_use' || c?.type === 'server_tool_use')) {
        const call = toolCall(String(c.name ?? 'tool'), { input: toolText(c.input) });
        calls.push(call);
        if (c.id) callsById.set(String(c.id), call);
      } else if (ev.type === 'user' && c?.type === 'tool_result') {
        const call = callsById.get(String(c.tool_use_id));
        if (!call) continue;
        const text = toolText(c.content) ?? '';
        if (c.is_error) call.error = text || 'failed';
        else call.output = text;
      }
    }
    if (ev.type === 'result') result = ev;
  }
  if (!result) return { error: `Claude Code exited (code ${code}) without a result. ${tail(stderr)}`.trim() };
  if (result.is_error) return { error: `Claude Code reported an error: ${String(result.result ?? result.subtype ?? 'unknown')}` };
  const u = result.usage ?? {};
  const cacheRead = Number(u.cache_read_input_tokens ?? 0);
  return {
    text: String(result.result ?? ''),
    model,
    tools: available === undefined ? { calls } : { available, calls },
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
 * What Codex 0.178 and 0.180 still give the model, because its model catalog decides it:
 * `exec`, a JavaScript runner in an isolated V8 with no files or network, which
 * can call apply_patch (refused in the read-only sandbox), the clock and tools
 * to ask or message the user. It can also list tool servers' resources (list_mcp_resources);
 * with no user config there are none (a real run on 2026-12-17 got
 * {"resources":[]}). To list them without a model call: `codex debug prompt-input`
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
  /** What Codex reported after this thread's last completed turn. Unknown when continuing a thread with no record of it. */
  private totals: Usage | undefined;
  private readonly exe: string;
  private readonly cwd: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  /** Pass `resume` to continue a thread started earlier (e.g. before a server restart). */
  constructor(exe: string, cwd: string, model: string, timeoutMs: number, resume?: AgentResume) {
    this.exe = exe;
    this.cwd = cwd;
    this.model = model;
    this.timeoutMs = timeoutMs;
    this.threadId = resume?.sessionId || undefined;
    this.totals = this.threadId ? resume?.usageTotals : undefined;
  }

  async send(input: string, signal: AbortSignal): Promise<TurnResult> {
    const common = ['--json', '--skip-git-repo-check', ...CODEX_TALK_ONLY_ARGS];
    if (this.model) common.push('-m', this.model);
    const before = this.threadId;
    const argv = before ? ['exec', 'resume', before, ...common, '-'] : ['exec', ...common, '-'];

    const r = await runProcess(this.exe, argv, input, this.cwd, signal, this.timeoutMs);
    const detail: FailureDetail = { argv, rawLines: r.lines, stderr: r.stderr, durationMs: r.durationMs };
    const parsed = parseCodexOutput(r.lines, r.code, r.stderr);
    if (parsed.threadId) this.threadId = parsed.threadId;
    if ('error' in parsed) throw new AgentError(parsed.error, detail);

    // Codex reports token use as running totals for the thread, so this turn's
    // share is the change since the last turn. A new thread starts from zero.
    // (A failed turn's tokens, if any, are counted in the next one.)
    const totals = parsed.usage;
    const baseline = before && this.threadId === before ? this.totals : ZERO_USAGE;
    const usage = totals && baseline ? usageSince(totals, baseline) : undefined;
    if (totals) this.totals = totals;
    return {
      text: parsed.text,
      usage,
      usageTotals: totals,
      tools: parsed.tools,
      sessionId: this.threadId,
      argv,
      rawLines: r.lines,
      stderr: r.stderr,
      durationMs: r.durationMs,
    };
  }
}

const ZERO_USAGE: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

/** `totals` minus `earlier`; undefined if any count went down, which would mean they aren't the same running total. */
export function usageSince(totals: Usage, earlier: Usage): Usage | undefined {
  const d = {
    inputTokens: totals.inputTokens - earlier.inputTokens,
    cachedInputTokens: totals.cachedInputTokens - earlier.cachedInputTokens,
    outputTokens: totals.outputTokens - earlier.outputTokens,
  };
  return d.inputTokens < 0 || d.cachedInputTokens < 0 || d.outputTokens < 0 ? undefined : d;
}

/** One Codex output item that isn't the reply itself, as a tool call. Reasoning and warnings aren't tool calls. */
function codexToolCall(item: Record<string, any>): ToolCall | null {
  const { id: _id, type, status, ...rest } = item;
  const failed = status === 'failed' || status === 'declined';
  switch (type) {
    case 'agent_message':
    case 'reasoning':
    case 'error':
      return null;
    case 'mcp_tool_call': {
      const error = item.error ? toolText(item.error.message ?? item.error) : failed ? String(status) : undefined;
      return toolCall(String(item.tool ?? 'tool'), { input: toolText(item.arguments), output: error ? undefined : toolText(item.result?.content ?? item.result), error });
    }
    case 'command_execution': {
      const code = typeof item.exit_code === 'number' ? item.exit_code : undefined;
      const error = failed || (code !== undefined && code !== 0) ? `exit code ${code ?? '?'} (${status ?? 'failed'})` : undefined;
      return toolCall('shell command', { input: toolText(item.command), output: toolText(item.aggregated_output), error });
    }
    case 'web_search':
      return toolCall('web search', { input: toolText(item.query) });
    case 'file_change':
      return toolCall('file change', { input: toolText(item.changes), error: failed ? String(status) : undefined });
    default: {
      // e.g. {"type":"tool_call","tool":"exec"}: Codex's JavaScript tool, reported by name only (0.178).
      const { tool, ...others } = rest;
      const name = typeof tool === 'string' && tool ? tool : String(type ?? 'unknown item');
      return toolCall(name, { input: Object.keys(others).length ? toolText(others) : undefined, error: failed ? String(status) : undefined });
    }
  }
}

/** Reads `codex exec --json` output. `usage` is as Codex reports it: running totals for the thread. */
export function parseCodexOutput(lines: string[], code: number | null, stderr: string): Parsed & { threadId?: string } {
  const texts: string[] = [];
  const calls: ToolCall[] = [];
  let threadId: string | undefined;
  let usage: Usage | undefined;
  let failure: string | undefined;
  for (const ev of parseJsonLines(lines)) {
    if (ev.type === 'thread.started' && typeof ev.thread_id === 'string') threadId = ev.thread_id;
    else if (ev.type === 'item.completed' && ev.item && typeof ev.item === 'object') {
      if (ev.item.type === 'agent_message') {
        if (typeof ev.item.text === 'string') texts.push(ev.item.text);
      } else {
        const call = codexToolCall(ev.item);
        if (call) calls.push(call);
      }
    } else if (ev.type === 'turn.completed' && ev.usage) {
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
  // Codex doesn't say which tools the model had, so `available` stays unset.
  return { text: texts.join('\n\n'), usage, threadId, tools: { calls } };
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
