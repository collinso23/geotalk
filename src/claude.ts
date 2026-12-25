// Claude Code, run for one turn through its mode for programs:
// `claude -p --output-format stream-json`. The first turn fixes the session's
// id; later turns resume it.

import { randomUUID } from 'node:crypto';
import {
  AgentError, forbidden, KEY_VARIABLE, parseLine, Pieces, recordOf, START_ANEW, tail, toolCall, toolText,
  type Agent, type AgentOptions, type FailureDetail, type ToolCall, type Turn, type TurnResult, type Usage,
} from './agents.ts';
import { runProgram } from './program.ts';
import { ROOM_SERVER, ROOM_TOOLS } from './tools.ts';

/** What makes Claude Code talk-only. Every turn has these, and every log records them. */
export const CLAUDE_ARGS = [
  '-p', '--output-format', 'stream-json', '--verbose',
  '--tools', '', // none of its own tools
  '--strict-mcp-config', // no tool server, except geotalk's (below)
  '--setting-sources', '', // none of your settings files, which can bring commands of their own (hooks)
  // Its thinking is shown, and your other Claude sessions can't write to it: the room and the log wouldn't show that.
  '--settings', '{"showThinkingSummaries":true,"crossSessionInbound":"refuse"}',
  '--disable-slash-commands', // no skills
  '--permission-mode', 'dontAsk', // whatever isn't allowed below is refused
];

/** The same, for what has no option: your CLAUDE.md files and memory, and updating itself in the middle of a room. */
const CLAUDE_ENV = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1' };

/** What Claude Code sends its models whatever geotalk switches off (2.1.340). It does nothing. The self-check compares each version's tools with this list. */
export const CLAUDE_BUILT_IN = ['DeferredToolPlaceholder'];

/** Claude Code's names for geotalk's tools. */
const PREFIX = `mcp__${ROOM_SERVER}__`;
const OWN = ROOM_TOOLS.map((t) => PREFIX + t.name);
const shortName = (tool: string) => (OWN.includes(tool) ? tool.slice(PREFIX.length) : tool);
const isAllowed = (call: ToolCall) => call.own === true || CLAUDE_BUILT_IN.includes(call.name);

export class ClaudeAgent implements Agent {
  readonly kind = 'claude' as const;
  private readonly options: AgentOptions;
  /** Set once a turn has finished: a first turn that was cut off is started afresh. */
  private sessionId: string | undefined;
  /** What the session had cost after its last finished turn. Unknown when continuing one with no record of it. */
  private cost: number | undefined;

  constructor(options: AgentOptions) {
    this.options = options;
    this.sessionId = options.resume?.sessionId || undefined;
    this.cost = this.sessionId ? options.resume?.usageTotals?.costUsd : 0;
  }

  async send(input: string, { signal, onPieces, onEnding, key, args = [] }: Turn): Promise<TurnResult> {
    const { command, cwd, model, timeoutMs, extra } = this.options;
    const server = key ? this.options.toolServer : undefined;
    const sessionId = this.sessionId ?? randomUUID();
    const argv = [
      ...CLAUDE_ARGS,
      ...(server ? ['--mcp-config', JSON.stringify({ mcpServers: { [ROOM_SERVER]: { type: 'stdio', ...server } } }), '--allowedTools', OWN.join(',')] : []),
      ...(model ? ['--model', model] : []),
      ...args,
      ...(extra?.args ?? []),
      this.sessionId ? '--resume' : '--session-id',
      sessionId,
    ];
    const reader = new ClaudeReader(server ? OWN : [], onPieces, sessionId);
    const env = { ...CLAUDE_ENV, ...(server && key ? { [KEY_VARIABLE]: key } : {}), ...extra?.env };
    const { code, ...detail } = await runProgram({ command, argv, input, cwd, env, timeoutMs, signal, onEnding, onLine: (line) => reader.read(line) });
    const { costUsd: cost, ...tokens } = reader.finish(code, detail);

    const before = this.cost;
    this.sessionId = sessionId;
    this.cost = cost;
    const usage: Usage = { ...tokens, ...(cost !== undefined && before !== undefined && cost >= before ? { costUsd: cost - before } : {}) };
    const { text, thinking, calls } = recordOf(reader.pieces.list);
    return {
      text,
      thinking,
      usage,
      usageTotals: { ...tokens, ...(cost === undefined ? {} : { costUsd: cost }) },
      tools: { ...(reader.available ? { available: reader.available } : {}), calls },
      model: reader.model,
      sessionId,
      ...detail,
    };
  }
}

/** Follows one turn in Claude Code's output, line by line. */
export class ClaudeReader {
  readonly pieces: Pieces;
  model: string | undefined;
  /** The tools Claude Code says the model has. */
  available: string[] | undefined;
  private readonly allowed: string[];
  private readonly sessionId: string | undefined;
  private result: Record<string, any> | undefined;

  constructor(allowed: string[], onPieces?: Turn['onPieces'], sessionId?: string) {
    this.allowed = allowed;
    this.sessionId = sessionId;
    this.pieces = new Pieces(onPieces);
  }

  /** Throws if a tool is on that should be off. False: a line that only counts, which the log can do without. */
  read(line: string): boolean {
    const ev = parseLine(line);
    if (ev?.type === 'system' && ev.subtype === 'thinking_tokens') return false;
    const isStart = ev?.type === 'system' && ev.subtype === 'init';
    if (this.sessionId && (isStart || ev?.session_id !== undefined) && ev?.session_id !== this.sessionId) throw new Error(`Claude Code isn't in the session it was asked for. ${START_ANEW}`);
    if (ev && isStart) this.start(ev);
    // The list of its tools comes first. Without it, nobody knows what the model can do.
    if (!this.available && (ev?.type === 'assistant' || (ev?.type === 'result' && !ev.is_error))) throw new Error("Claude Code didn't say which tools the model has, so geotalk stopped it.");
    if (ev?.type === 'result') this.result = ev;
    const content: Record<string, any>[] = Array.isArray(ev?.message?.content) ? ev.message.content : [];
    for (const c of content) {
      if (ev?.type === 'assistant') this.said(c);
      else if (ev?.type === 'user' && c?.type === 'tool_result') this.toolEnded(c);
    }
    return true;
  }

  private start(ev: Record<string, any>): void {
    if (typeof ev.model === 'string') this.model = ev.model;
    if (!Array.isArray(ev.tools)) return;
    const tools = ev.tools.map(String);
    this.available = tools.map(shortName);
    const surplus = tools.filter((t) => !this.allowed.includes(t));
    if (surplus.length > 0) throw new Error(`Claude Code offered tools that should be off: ${surplus.join(', ')}. Geotalk stopped it before it could use them.`);
    if (this.allowed.length === 0) return;
    const server = (Array.isArray(ev.mcp_servers) ? ev.mcp_servers : []).find((s: any) => s?.name === ROOM_SERVER);
    if (!server || server.status === 'failed') throw new Error("Geotalk's tools didn't start in Claude Code.");
  }

  private said(c: Record<string, any>): void {
    if (c?.type === 'text') this.pieces.add('text', c.text);
    else if (c?.type === 'thinking') this.pieces.add('thinking', c.thinking);
    else if (c?.type === 'tool_use' || c?.type === 'server_tool_use') {
      const name = String(c.name ?? 'tool');
      const call = toolCall(shortName(name), { own: OWN.includes(name) || undefined, input: toolText(c.input) });
      this.pieces.tool(String(c.id), call, true);
      // This kind runs at Anthropic, so nothing on this computer could have refused it.
      if (c.type === 'server_tool_use') throw forbidden('Claude Code', call);
    }
  }

  private toolEnded(c: Record<string, any>): void {
    const call = this.pieces.call(String(c.tool_use_id));
    if (!call) return;
    const text = toolText(c.content) ?? '';
    const ended = toolCall(call.name, { ...call, ...(c.is_error ? { error: text || 'failed' } : { output: text }) });
    this.pieces.tool(String(c.tool_use_id), ended, false);
    if (isAllowed(call)) return;
    // The model can ask for a tool it doesn't have. That is refused, and harmless.
    if (!c.is_error) throw forbidden('Claude Code', ended);
  }

  /** The counts as Claude Code reports them: this turn's tokens, and what the session has cost so far. Throws if the turn failed. */
  finish(code: number | null, detail: FailureDetail): Usage {
    const r = this.result;
    if (!r) throw new AgentError(`Claude Code exited (code ${code}) without a result. ${tail(detail.stderr)}`.trim(), detail);
    if (r.is_error) throw new AgentError(`Claude Code reported an error: ${String(r.result ?? r.subtype ?? 'unknown')}`, detail);
    for (const p of this.pieces.list) if (p.kind === 'tool' && p.running && !isAllowed(p.call)) throw new AgentError(forbidden('Claude Code', p.call, false).message, detail);
    // Its last text, if it wasn't already there as a piece.
    if (!this.pieces.list.some((p) => p.kind === 'text')) this.pieces.add('text', r.result);
    const u = r.usage ?? {};
    const cached = Number(u.cache_read_input_tokens ?? 0);
    const thinking = u.output_tokens_details?.thinking_tokens;
    return {
      inputTokens: Number(u.input_tokens ?? 0) + cached + Number(u.cache_creation_input_tokens ?? 0),
      cachedInputTokens: cached,
      outputTokens: Number(u.output_tokens ?? 0),
      ...(typeof thinking === 'number' ? { thinkingTokens: thinking } : {}),
      ...(typeof r.total_cost_usd === 'number' ? { costUsd: r.total_cost_usd } : {}),
    };
  }
}
