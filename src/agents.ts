// What the rest of geotalk uses to run an agent for one turn: send it text,
// follow what it does piece by piece, and get the result. How each program is
// run is in claude.ts and codex.ts; the process itself is in program.ts.
// An agent keeps its own memory of the conversation between turns, so geotalk
// only sends it what is new.

export type AgentKind = 'claude' | 'codex' | 'echo';

export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  /** Everything the agent wrote, its thinking included. */
  outputTokens: number;
  /** How much of that was thinking. Absent in records from before 2026-12-25, which counted Codex's thinking twice. */
  thinkingTokens?: number;
  /** Claude Code reports a cost at API prices even on a subscription. */
  costUsd?: number;
}

/** A tool call seen in the program's own output, not the model's description of one. */
export interface ToolCall {
  name: string;
  /** One of geotalk's own tools for this room. */
  own?: true;
  /** Its arguments or command, shortened. */
  input?: string;
  /** What came back, shortened. */
  output?: string;
  /** Set when the call failed or was refused. */
  error?: string;
}

/** Tool activity in one turn, read from the program's output (rule 4: observed, not claimed). */
export interface ToolActivity {
  /** The tools the program says the model had this turn. Only Claude Code reports this; undefined means not reported. */
  available?: string[];
  calls: ToolCall[];
}

/** One finished piece of a turn. A tool call is there from its start, and `running` until it ends. */
export type Piece = { kind: 'thinking' | 'text'; text: string } | { kind: 'tool'; call: ToolCall; running?: true };

/** What a turn's pieces add up to, also those of a turn that was cut off. */
export function recordOf(pieces: readonly Piece[]): { text: string; thinking: string[]; calls: ToolCall[] } {
  const texts = (kind: 'thinking' | 'text') => pieces.flatMap((p) => (p.kind === kind ? [p.text] : []));
  return { text: texts('text').join('\n\n'), thinking: texts('thinking'), calls: pieces.flatMap((p) => (p.kind === 'tool' ? [p.call] : [])) };
}

/** Collects a turn's pieces as they arrive, and tells whoever follows the turn. */
export class Pieces {
  readonly list: Piece[] = [];
  private readonly places = new Map<string, number>();
  private readonly changed: (pieces: Piece[]) => void;

  constructor(onChange: (pieces: Piece[]) => void = () => {}) {
    this.changed = onChange;
  }

  add(kind: 'thinking' | 'text', text: unknown): void {
    if (typeof text !== 'string' || !text.trim()) return;
    this.list.push({ kind, text: text.trim() });
    this.changed(this.list);
  }

  /** A tool call by the id the program gives it: new, or more about one that is already here. */
  tool(id: string, call: ToolCall, running: boolean): void {
    const at = this.places.get(id) ?? this.list.length;
    this.places.set(id, at);
    this.list[at] = { kind: 'tool', call, ...(running ? { running: true as const } : {}) };
    this.changed(this.list);
  }

  call(id: string): ToolCall | undefined {
    const piece = this.list[this.places.get(id) ?? -1];
    return piece?.kind === 'tool' ? piece.call : undefined;
  }
}

/** One turn, as the rest of geotalk asks for it. */
export interface Turn {
  /** Aborting it stops the program and everything it started. */
  signal: AbortSignal;
  /** Called with all pieces so far, whenever one arrives or a tool call ends. */
  onPieces?: (pieces: Piece[]) => void;
  /** Called when geotalk ends the program early, for whatever reason. It takes a moment to be gone; nothing it still asks for should count. */
  onEnding?: () => void;
  /** Good for geotalk's own tools, during this turn only. Without it the agent gets none. */
  key?: string;
  /** More arguments for the program. They hold the turn to what the self-check checked (see Gate in talk-check.ts). */
  args?: string[];
}

export interface TurnResult {
  /** Everything the agent said outside its tools. */
  text: string;
  /** What it showed of its thinking: often a summary, or nothing. */
  thinking?: string[];
  /** This turn's tokens. */
  usage?: Usage;
  /**
   * The counts as the program reported them. For Codex, all are running totals
   * for its thread; for Claude Code, only the cost is one, for its session.
   * Logged so a restart can carry on from them.
   */
  usageTotals?: Usage;
  tools?: ToolActivity;
  model?: string;
  sessionId?: string;
  argv: string[];
  rawLines: string[];
  stderr: string;
  durationMs: number;
}

/** What the log says about an agent's session, for continuing it (e.g. after a server restart). */
export interface AgentResume {
  /** Claude session id or Codex thread id. */
  sessionId: string;
  /** What the program reported after the session's last completed turn (see TurnResult.usageTotals). */
  usageTotals?: Usage;
}

export interface Agent {
  readonly kind: AgentKind;
  send(input: string, turn: Turn): Promise<TurnResult>;
}

/** How to run one agent. */
export interface AgentOptions {
  /** The program, and any arguments that come before geotalk's own. */
  command: string[];
  /** Its own empty folder, the same one every turn. */
  cwd: string;
  /** Blank means the program's default model. */
  model: string;
  timeoutMs: number;
  /** Continues a session started earlier (e.g. before a server restart). */
  resume?: AgentResume;
  /** How to start geotalk's tool server for this agent. Without it the agent has no tools. */
  toolServer?: { command: string; args: string[] };
  /** Only for the self-check, which swaps in a fake model and invented settings. */
  extra?: { args?: string[]; env?: Record<string, string> };
}

/** The variable that carries a turn's key to geotalk's tool server (src/mcp.ts), so it is on no command line and in no log. */
export const KEY_VARIABLE = 'GEOTALK_ROOM_KEY';

export interface FailureDetail {
  argv: string[];
  rawLines: string[];
  stderr: string;
  durationMs: number;
}

/** The turn failed. The message says why, for you. */
export class AgentError extends Error {
  readonly detail: FailureDetail;
  constructor(message: string, detail: FailureDetail) {
    super(message);
    this.name = 'AgentError';
    this.detail = detail;
  }
}

/** The turn was stopped on purpose. */
export class AbortedError extends Error {
  readonly detail?: FailureDetail;
  constructor(detail?: FailureDetail) {
    super('Turn aborted.');
    this.name = 'AbortedError';
    this.detail = detail;
  }
}

// ---- helpers for reading a program's output ---------------------------------

/** One line of JSON output, or null for anything else (which is kept in the log). */
export function parseLine(line: string): Record<string, any> | null {
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/** The end of a program's error output. */
export function tail(text: string, n = 400): string {
  const t = text.trim();
  return t.length > n ? '…' + t.slice(-n) : t;
}

const TOOL_TEXT_CAP = 2000;

/** A tool's input or output as short text: strings as they are, content blocks by their text, anything else as JSON. */
export function toolText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  let text: string;
  if (typeof value === 'string') text = value;
  else if (Array.isArray(value) && value.every((c) => c && typeof c === 'object' && typeof c.text === 'string')) {
    text = value.map((c) => c.text).join('\n');
  } else text = JSON.stringify(value);
  return text.length > TOOL_TEXT_CAP ? `${text.slice(0, TOOL_TEXT_CAP)}… (${text.length - TOOL_TEXT_CAP} more characters in the log)` : text;
}

/** Leaves out fields that have no value, so the log and the page only show what was seen. */
export function toolCall(name: string, fields: Omit<ToolCall, 'name'>): ToolCall {
  const call: ToolCall = { name };
  if (fields.own) call.own = true;
  for (const key of ['input', 'output', 'error'] as const) if (fields[key] !== undefined) call[key] = fields[key];
  return call;
}

/** The watch during each turn: a tool that should be off ran anyway, or may have (`ran` false). Throwing this ends the turn. */
export function forbidden(program: string, call: ToolCall, ran = true): Error {
  if (!ran) return new Error(`${program} asked for a tool that geotalk doesn't know: ${call.name}. It doesn't say whether the tool ran, so geotalk stopped the turn.`);
  const input = call.input ? ` (${call.input.length > 200 ? `${call.input.slice(0, 200)}…` : call.input})` : '';
  return new Error(`${program} used a tool that should be off: ${call.name}${input}. Geotalk stopped it, but can't undo what it did. Check that before you resume.`);
}

/** What you can do when a program doesn't continue an agent's own conversation. Going on would give it only what's new. */
export const START_ANEW = "It wouldn't remember this room. Remove this agent and add a new one, which gets the whole conversation.";

export const ZERO_USAGE: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, thinkingTokens: 0 };

/**
 * `totals` minus `earlier`. Undefined if they can't be compared: a count went
 * down, or `earlier` is from before thinking was counted once (see Usage).
 */
export function usageSince(totals: Usage, earlier: Usage): Usage | undefined {
  if (totals.thinkingTokens !== undefined && earlier.thinkingTokens === undefined) return undefined;
  const d: Usage = {
    inputTokens: totals.inputTokens - earlier.inputTokens,
    cachedInputTokens: totals.cachedInputTokens - earlier.cachedInputTokens,
    outputTokens: totals.outputTokens - earlier.outputTokens,
    ...(totals.thinkingTokens === undefined ? {} : { thinkingTokens: totals.thinkingTokens - (earlier.thinkingTokens ?? 0) }),
  };
  return Object.values(d).some((n) => n < 0) ? undefined : d;
}

// ---- Echo: no process and no tokens, for trying the board's controls -----------

export class EchoAgent implements Agent {
  readonly kind = 'echo' as const;
  private turn = 0;
  private readonly delayMs: number;

  constructor(delayMs = 900) {
    this.delayMs = delayMs;
  }

  async send(input: string, { signal }: Turn): Promise<TurnResult> {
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
      usage: ZERO_USAGE,
      model: 'echo',
      argv: [],
      rawLines: [],
      stderr: '',
      durationMs: Date.now() - started,
    };
  }
}
