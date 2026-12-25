// Stands in for Claude Code and Codex in the tests. It takes the same options,
// prints the same kinds of lines, and starts geotalk's tool server as they do.
//
//   node test/stand-in.ts claude|codex <the options geotalk gives the real one>
//
// What it does in each turn is in script.json in its work folder. What it was
// given goes to seen.jsonl there, one line per turn.

import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

export type Step =
  | { think: string }
  | { say: string }
  /** One of geotalk's tools. */
  | { use: string; args?: Record<string, unknown> }
  | { wait: number }
  /** A tool of the program itself, which should be off. */
  | { other: string; refused?: true }
  /** Goes on until it is stopped, with a program of its own that does too. */
  | { hang: true }
  /** Ends without a result. */
  | { crash: number }
  /** Reports an error, as when a subscription's limit is reached. */
  | { fail: string };

export interface Seen {
  argv: string[];
  input: string;
  /** The names in its environment, and the values of geotalk's own. */
  env: string[];
  key?: string;
  pid: number;
}

type Json = Record<string, any>;
const print = (line: Json) => process.stdout.write(`${JSON.stringify(line)}\n`);

/** The least an MCP client does: open, then call. */
class ToolServer {
  private readonly child: ChildProcess;
  private readonly answers = new Map<number, (message: Json) => void>();
  private next = 0;

  constructor(command: string, args: string[], env: NodeJS.ProcessEnv) {
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env, windowsHide: true });
    createInterface({ input: this.child.stdout as NodeJS.ReadableStream }).on('line', (line) => {
      const message = JSON.parse(line) as Json;
      this.answers.get(message.id)?.(message);
    });
  }

  request(method: string, params: Json): Promise<Json> {
    const id = this.next++;
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((done) => this.answers.set(id, done));
  }

  /** Resolves to its tools, or to null if it doesn't start. */
  async open(): Promise<string[] | null> {
    const failed = new Promise<null>((done) => {
      this.child.on('error', () => done(null));
      this.child.on('exit', () => done(null));
    });
    const opened = await Promise.race([this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } }), failed]);
    if (!opened) return null;
    return (await this.request('tools/list', {})).result.tools.map((t: Json) => t.name);
  }

  async call(name: string, args: Json): Promise<{ content: Json[]; isError?: boolean }> {
    return (await this.request('tools/call', { name, arguments: args })).result;
  }

  close(): void {
    this.child.stdin?.end();
  }
}

// ---- what it was started with --------------------------------------------------

const [kind, ...argv] = process.argv.slice(2);
const after = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
/** Codex's `-c name=value` settings. */
const settings: Json = Object.fromEntries(
  argv.flatMap((a, i) => (argv[i - 1] === '-c' ? [[a.slice(0, a.indexOf('=')), JSON.parse(a.slice(a.indexOf('=') + 1))]] : [])),
);

function toolServer(): ToolServer | undefined {
  if (kind === 'claude') {
    const config = JSON.parse(after('--mcp-config') ?? '{}').mcpServers?.geotalk_room;
    return config && new ToolServer(config.command, config.args, process.env);
  }
  const at = (name: string) => settings[`mcp_servers.geotalk_room.${name}`];
  if (!at('command')) return undefined;
  // Codex passes on only what a program can't do without, and the variables it is told to.
  const names: string[] = ['PATH', 'Path', 'SystemRoot', 'TEMP', 'HOME', 'USERPROFILE', ...at('env_vars')];
  return new ToolServer(at('command'), at('args'), Object.fromEntries(names.filter((n) => process.env[n]).map((n) => [n, process.env[n]])));
}

// ---- how each of them prints a turn ----------------------------------------------

const PREFIX = 'mcp__geotalk_room__';
let items = 0;
/** Running totals over the turns in this folder, as both programs report some of their counts. */
const turn = existsSync('seen.jsonl') ? readFileSync('seen.jsonl', 'utf8').trim().split('\n').length + 1 : 1;

const claude = {
  start(session: string, tools: string[] | null | undefined) {
    print({ type: 'system', subtype: 'init', session_id: session, model: 'claude-stand-in', tools: (tools ?? []).map((t) => PREFIX + t), mcp_servers: tools === undefined ? [] : [{ name: 'geotalk_room', status: tools ? 'connected' : 'failed' }] });
  },
  think: (thinking: string) => print({ type: 'assistant', message: { content: [{ type: 'thinking', thinking }] } }),
  say: (text: string) => print({ type: 'assistant', message: { content: [{ type: 'text', text }] } }),
  async tool(own: boolean, name: string, input: Json, run: () => Promise<{ content: Json[]; isError?: boolean }>) {
    const id = `toolu_${++items}`;
    print({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: own ? PREFIX + name : name, input }] } });
    const { content, isError } = await run();
    print({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });
  },
  fail: (message: string) => print({ type: 'result', subtype: 'success', is_error: true, result: message, usage: {} }),
  end: (last: string) =>
    print({ type: 'result', subtype: 'success', is_error: false, result: last, total_cost_usd: turn * 0.5, usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 30, output_tokens_details: { thinking_tokens: 12 } } }),
};

const codex: typeof claude = {
  start(session) {
    print({ type: 'thread.started', thread_id: session });
    print({ type: 'turn.started' });
  },
  think: (text) => print({ type: 'item.completed', item: { id: `item_${items++}`, type: 'reasoning', text } }),
  say: (text) => print({ type: 'item.completed', item: { id: `item_${items++}`, type: 'agent_message', text } }),
  async tool(own, name, input, run) {
    const id = `item_${items++}`;
    if (own) {
      const item = { id, type: 'mcp_tool_call', server: 'geotalk_room', tool: name, arguments: input, result: null, error: null };
      print({ type: 'item.started', item: { ...item, status: 'in_progress' } });
      const { content, isError } = await run();
      print({ type: 'item.completed', item: { ...item, result: { content, structured_content: null }, status: isError ? 'failed' : 'completed' } });
    } else if ((await run()).isError) {
      print({ type: 'item.completed', item: { id, type: 'tool_call', tool: 'exec_command' } }); // asked for in vain: only the name
    } else {
      const item = { id, type: 'command_execution', command: name, aggregated_output: '', exit_code: null };
      print({ type: 'item.started', item: { ...item, status: 'in_progress' } });
      print({ type: 'item.completed', item: { ...item, exit_code: 0, status: 'completed' } });
    }
  },
  fail: (message) => print({ type: 'turn.failed', error: { message } }),
  end: () => print({ type: 'turn.completed', usage: { input_tokens: 125 * turn, cached_input_tokens: 100 * turn, output_tokens: 30 * turn, reasoning_output_tokens: 12 * turn } }),
};

// ---- one turn ---------------------------------------------------------------------

async function main(): Promise<void> {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const script = JSON.parse(readFileSync('script.json', 'utf8')) as Step[][];
  const seen: Seen = { argv, input, env: Object.keys(process.env), key: process.env.GEOTALK_ROOM_KEY, pid: process.pid };
  appendFileSync('seen.jsonl', `${JSON.stringify(seen)}\n`);

  const like = kind === 'claude' ? claude : codex;
  const session = kind === 'claude' ? (after('--resume') ?? after('--session-id')) : argv[1] === 'resume' ? argv[2] : `thread-${process.pid}`;
  const server = toolServer();
  like.start(String(session), server && (await server.open()));
  let last = '';
  for (const step of script[turn - 1] ?? []) {
    if ('think' in step) like.think(step.think);
    else if ('say' in step) like.say((last = step.say));
    else if ('wait' in step) await new Promise((done) => setTimeout(done, step.wait));
    else if ('use' in step) await like.tool(true, step.use, step.args ?? {}, async () => (server ? server.call(step.use, step.args ?? {}) : { content: [{ type: 'text', text: 'No such tool.' }], isError: true }));
    else if ('other' in step) {
      await like.tool(false, step.other, {}, async () => ({ content: [{ type: 'text', text: step.refused ? 'No such tool available.' : 'done' }], isError: step.refused }));
    } else if ('hang' in step) {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
      writeFileSync('child.txt', String(child.pid));
      await new Promise(() => {});
    } else if ('crash' in step) {
      process.stderr.write('something broke');
      process.exit(step.crash);
    } else {
      like.fail(step.fail);
      process.exit(1);
    }
  }
  like.end(last);
  server?.close();
}

if (process.argv[1] === import.meta.filename) await main();
