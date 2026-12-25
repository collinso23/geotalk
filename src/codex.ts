// Codex, run for one turn through its mode for programs: `codex exec --json`.
// The first turn starts a thread; later turns use `codex exec resume <id>`.

import {
  AgentError, forbidden, KEY_VARIABLE, parseLine, Pieces, recordOf, START_ANEW, tail, toolCall, toolText, usageSince, ZERO_USAGE,
  type Agent, type AgentOptions, type FailureDetail, type ToolCall, type Turn, type TurnResult, type Usage,
} from './agents.ts';
import { runProgram } from './program.ts';
import { ROOM_SERVER, ROOM_TOOLS } from './tools.ts';

/** One setting on the command line. The value is TOML, where text, lists and true/false look as in JSON. */
export const setting = (name: string, value: unknown) => ['-c', `${name}=${JSON.stringify(value)}`];

const FEATURES_OFF = [
  'shell_tool', 'unified_exec', 'shell_snapshot', 'multi_agent', 'view_image', 'image_generation', 'browser_use',
  'computer_use', 'apps', 'plugins', 'sleep_tool', 'goals',
  'hooks', // commands of yours that run by themselves. They have a file of their own, which --ignore-user-config doesn't skip
  'memories',
];

/**
 * What makes Codex talk-only. Every turn has these, and every log records them.
 *
 * `--ignore-user-config` skips `%USERPROFILE%\.codex\config.toml`; sign-in still
 * works. That file is where the Codex desktop app adds its tool servers (a
 * JavaScript runner, `node_repl`) and plugins, which the feature switches don't
 * turn off. It also holds your default model, so that one doesn't count here
 * (see ModelList in talk-check.ts).
 *
 * Codex refuses to start if it doesn't know one of these, so an update can't
 * silently drop one. Your `~/.codex/AGENTS.md`, if you make one, is read anyway:
 * no option leaves it out.
 */
export const CODEX_ARGS = [
  '--json', '--skip-git-repo-check',
  '--ignore-user-config', '--ignore-rules',
  ...setting('sandbox_mode', 'read-only'),
  ...setting('approval_policy', 'never'), // whatever would need your permission is refused
  '--web-search', 'disabled',
  ...setting('agents.enabled', false), // recent models get subagents whatever the features say
  ...setting('skills.include_instructions', false), // the names of your skills
  ...FEATURES_OFF.flatMap((f) => setting(`features.${f}`, false)),
  '--reasoning-summary', 'detailed', // show its thinking, if the model does
];

/**
 * What Codex gives its models whatever geotalk switches off (0.180, all models
 * on its list). `exec` runs JavaScript in an isolated engine without files or
 * network; the others are reached directly or through it. None can change a
 * file, run a command or reach the web: apply_patch is refused by the
 * read-only sandbox, and the resource tools find no server that has any.
 * The self-check compares each version's tools with this list.
 */
export const CODEX_BUILT_IN = [
  'exec', 'wait', 'request_user_input_async', 'send_message_to_user_async', 'message_user__request_user_input', 'clock__curr_time',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource', 'apply_patch',
];

export class CodexAgent implements Agent {
  readonly kind = 'codex' as const;
  private readonly options: AgentOptions;
  /** Set once a turn has finished: a first turn that was cut off is started afresh. */
  private threadId: string | undefined;
  /** What Codex reported after this thread's last finished turn. Unknown if it reported nothing, or when continuing a thread with no record of it. */
  private totals: Usage | undefined;

  constructor(options: AgentOptions) {
    this.options = options;
    this.threadId = options.resume?.sessionId || undefined;
    this.totals = this.threadId ? options.resume?.usageTotals : undefined;
  }

  async send(input: string, { signal, onPieces, onEnding, key, args = [] }: Turn): Promise<TurnResult> {
    const { command, cwd, model, timeoutMs, extra } = this.options;
    const server = key ? this.options.toolServer : undefined;
    const before = this.threadId;
    const at = `mcp_servers.${ROOM_SERVER}`;
    const argv = [
      'exec',
      ...(before ? ['resume', before] : []),
      ...CODEX_ARGS,
      ...(server
        ? [
            ...setting(`${at}.command`, server.command),
            ...setting(`${at}.args`, server.args),
            ...setting(`${at}.env_vars`, [KEY_VARIABLE]), // passes the key on by name
            ...setting(`${at}.enabled_tools`, ROOM_TOOLS.map((t) => t.name)),
            ...setting(`${at}.default_tools_approval_mode`, 'approve'),
            ...setting(`${at}.required`, true), // no turn without them
          ]
        : []),
      ...(model ? ['-m', model] : []),
      ...args,
      ...(extra?.args ?? []),
      '-',
    ];
    const reader = new CodexReader(onPieces, before);
    const env = { ...(server && key ? { [KEY_VARIABLE]: key } : {}), ...extra?.env };
    const { code, ...detail } = await runProgram({ command, argv, input, cwd, env, timeoutMs, signal, onEnding, onLine: (line) => reader.read(line) });
    const totals = reader.finish(code, detail);
    const { threadId } = reader;
    if (!threadId) throw new AgentError("Codex didn't say which thread this turn is in, so it couldn't be continued.", detail);

    // Codex reports running totals for the thread, so this turn's share is the
    // change since the last finished turn. A new thread starts from zero.
    const baseline = before ? this.totals : ZERO_USAGE;
    this.threadId = threadId;
    this.totals = totals;
    const { text, thinking, calls } = recordOf(reader.pieces.list);
    return {
      text,
      thinking,
      usage: totals && baseline ? usageSince(totals, baseline) : undefined,
      usageTotals: totals,
      tools: { calls }, // Codex doesn't say which tools the model had
      sessionId: threadId,
      ...detail,
    };
  }
}

/**
 * What Codex reports as an item of its own kind when it really runs: a command,
 * a file change, a call of a tool server. As a bare name it was asked for in
 * vain, because the model doesn't have it or the sandbox refused it (seen on
 * 0.180, with these tools on and off).
 */
const IN_VAIN = /^(apply_patch|exec_command|shell_command|shell|mcp__.+)$/;

/** Items that aren't tools. */
const NOT_TOOLS = ['agent_message', 'reasoning', 'todo_list', 'error'];

/** Follows one turn in Codex's output, line by line. */
export class CodexReader {
  readonly pieces: Pieces;
  threadId: string | undefined;
  /** The thread it was asked to continue, if any. */
  private readonly before: string | undefined;
  private usage: Usage | undefined;
  private finished = false;
  private failure: string | undefined;

  constructor(onPieces?: Turn['onPieces'], before?: string) {
    this.pieces = new Pieces(onPieces);
    this.before = before;
  }

  /** Throws if Codex runs a tool that should be off. */
  read(line: string): void {
    const ev = parseLine(line);
    switch (ev?.type) {
      case 'thread.started':
        if (typeof ev.thread_id === 'string') this.threadId = ev.thread_id;
        // It does this without a word if it doesn't find the thread.
        if (this.before && this.threadId !== this.before) throw new Error(`Codex started another thread instead of continuing this one. ${START_ANEW}`);
        return;
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        if (ev.item && typeof ev.item === 'object') this.item(ev.item, ev.type !== 'item.completed');
        return;
      case 'turn.completed': {
        this.finished = true;
        const u = ev.usage;
        if (!u) return;
        this.usage = {
          inputTokens: Number(u.input_tokens ?? 0),
          cachedInputTokens: Number(u.cached_input_tokens ?? 0),
          outputTokens: Number(u.output_tokens ?? 0), // its thinking included
          thinkingTokens: Number(u.reasoning_output_tokens ?? 0),
        };
        return;
      }
      case 'turn.failed':
        this.failure = String(ev.error?.message ?? 'turn failed');
        return;
      case 'error': // also a passing one, such as a connection it then made again
        this.failure = String(ev.message ?? 'error');
        return;
    }
  }

  private item(item: Record<string, any>, running: boolean): void {
    if (item.type === 'agent_message' && !running) this.pieces.add('text', item.text);
    if (item.type === 'reasoning' && !running) this.pieces.add('thinking', item.text);
    if (NOT_TOOLS.includes(item.type)) return;
    const call = codexToolCall(item);
    this.pieces.tool(String(item.id), call, running);
    if (!isAllowed(item)) throw forbidden('Codex', call, item.type !== 'tool_call');
  }

  /** The thread's running totals. Throws if the turn failed. */
  finish(code: number | null, detail: FailureDetail): Usage | undefined {
    if (this.finished) return this.usage;
    if (this.failure) throw new AgentError(`Codex reported an error: ${this.failure}`, detail);
    throw new AgentError(`Codex exited (code ${code}) before the end of its turn. ${tail(detail.stderr)}`.trim(), detail);
  }
}

/** Whether an item is geotalk's own tool, one of Codex's that can't do harm, or something that was refused. */
function isAllowed(item: Record<string, any>): boolean {
  switch (item.type) {
    case 'mcp_tool_call':
      return item.server === ROOM_SERVER || (item.server === 'codex' && CODEX_BUILT_IN.includes(item.tool));
    case 'tool_call': // by name only: Codex doesn't say whether it ran
      return CODEX_BUILT_IN.includes(item.tool) || IN_VAIN.test(item.tool);
    default: // a command, a file change, a web search, a subagent, or something geotalk doesn't know. "failed" isn't enough: it may have done part of its work
      return item.status === 'declined';
  }
}

/** One Codex item as a tool call. */
function codexToolCall(item: Record<string, any>): ToolCall {
  const { id: _id, type, status, ...rest } = item;
  const failed = status === 'failed' || status === 'declined' ? String(status) : undefined;
  switch (type) {
    case 'mcp_tool_call': {
      const came = toolText(item.result?.content ?? item.result);
      // A tool that refuses says why in its result; `error` is for a call that didn't get there.
      const error = item.error ? toolText(item.error.message ?? item.error) : failed && (came || failed);
      return toolCall(String(item.tool ?? 'tool'), { own: item.server === ROOM_SERVER || undefined, input: toolText(item.arguments), output: error ? undefined : came, error });
    }
    case 'command_execution': {
      const code = typeof item.exit_code === 'number' ? item.exit_code : undefined;
      const error = failed || (code !== undefined && code !== 0) ? `exit code ${code ?? '?'} (${status ?? 'failed'})` : undefined;
      return toolCall('shell command', { input: toolText(item.command), output: toolText(item.aggregated_output), error });
    }
    case 'web_search':
      return toolCall('web search', { input: toolText(item.query) });
    case 'file_change':
      return toolCall('file change', { input: toolText(item.changes), error: failed });
    default: {
      // e.g. {"type":"tool_call","tool":"exec"}: Codex's JavaScript tool, reported by name only.
      const { tool, ...others } = rest;
      const name = typeof tool === 'string' && tool ? tool : String(type ?? 'unknown item');
      return toolCall(name, {
        own: name.startsWith(`mcp__${ROOM_SERVER}__`) || undefined,
        input: Object.keys(others).length ? toolText(others) : undefined,
        error: failed ?? (type === 'tool_call' && IN_VAIN.test(name) ? 'refused' : undefined),
      });
    }
  }
}
