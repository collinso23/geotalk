// Geotalk's MCP program: the small go-between that lets an agent use geotalk's
// tools. It speaks MCP (JSON-RPC, one message per line, over stdin and stdout)
// and passes tool calls to the geotalk server.
//
//   node src/mcp.ts --as claude --port 4317 --max-wait 3500
//     for one of your own sessions; the app starts it
//   node src/mcp.ts --room --port 4317
//     for an agent geotalk runs, during one turn; the turn's key is in GEOTALK_ROOM_KEY
//
// Only protocol messages may go to stdout. Everything else goes to stderr.

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { KEY_VARIABLE } from './agents.ts';
import { INSTRUCTIONS, isApp, isSessionId, ROOM_SERVER, ROOM_TOOLS, TOOLS } from './tools.ts';

/** Protocol versions this program can speak, newest first. */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const HELLO_MS = 20_000;
const PROGRESS_MS = 60_000;
/** Without --max-wait, stay under the 60 seconds that Codex allows a tool call by default. */
const DEFAULT_MAX_WAIT_SEC = 50;
/** How long one request to the server is held; longer waits are made of several. */
const HOLD_MS = 55_000;
/** If the server goes away during a wait (a restart), keep trying this long. */
const AWAY_MS = 3 * 60_000;

function option(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const forRoom = process.argv.includes('--room');
const key = process.env[KEY_VARIABLE];
const app = option('--as');
const port = Number(option('--port') ?? 4317);
const maxWaitMs = Number(option('--max-wait') ?? DEFAULT_MAX_WAIT_SEC) * 1000;
if (!(forRoom ? key : isApp(app)) || !Number.isInteger(port) || port < 1 || port > 65535 || !(maxWaitMs > 0)) {
  console.error('Usage: node src/mcp.ts --as claude|codex [--port 4317] [--max-wait <seconds>]');
  console.error(`   or: node src/mcp.ts --room [--port 4317], with a turn's key in ${KEY_VARIABLE}`);
  process.exit(2);
}

const connection = randomUUID();

/**
 * The app's own id for the session that is calling, so it keeps its place in a
 * room when the app restarts. Claude Code gives it to the programs it starts;
 * one program serves one session. Codex puts it in each call (seen in the
 * source of 0.178 and 0.180); subagents carry their main session's id.
 */
function sessionOf(meta: any): string | undefined {
  const id = app === 'claude' ? process.env.CLAUDE_CODE_SESSION_ID : meta?.sessionId;
  return isSessionId(id) ? id : undefined;
}

/** The sessions this program has served, newest last, so a restarted server knows they are there. */
const sessions = new Set<string>();
const MAX_SESSIONS = 50;
function remember(session: string | undefined): void {
  if (!session) return;
  sessions.delete(session);
  sessions.add(session);
  if (sessions.size > MAX_SESSIONS) sessions.delete([...sessions][0]);
}
if (app === 'claude') remember(sessionOf(undefined));
const NOT_RUNNING = `Geotalk isn't running. Ask the user to start it: run "npm start" in ${join(import.meta.dirname, '..')}`;

type Id = string | number;
type Message = { jsonrpc?: string; id?: Id | null; method?: string; params?: any };

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

// ---- talking to the geotalk server ------------------------------------------

/** The server couldn't be reached at all, as opposed to answering with an error. */
class AwayError extends Error {}

async function post(path: string, body: unknown, signal?: AbortSignal, timeoutMs = HOLD_MS + 20_000): Promise<any> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let res: Response;
  let data: any;
  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    data = await res.json();
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new AwayError(NOT_RUNNING);
  }
  if (res.status === 503) throw new AwayError(NOT_RUNNING); // it is stopping
  if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : `Geotalk answered with an error (${res.status}).`);
  return data;
}

let client = 'unknown client';
let greeting: NodeJS.Timeout | undefined;

/** Tells the server this session is there, so the Connections page can show it. Never disturbs the session. */
async function hello(): Promise<void> {
  await post('/api/connections/hello', { connection, as: app, client, sessions: [...sessions] }, undefined, 5_000).catch(() => {});
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
  });

/** One tool call. A wait is asked for again and again until something arrives or the longest wait is over. */
async function callTool(name: string, args: unknown, session: string | undefined, signal: AbortSignal): Promise<any> {
  if (forRoom) return post(`/api/turn/${encodeURIComponent(name)}`, { key, args }, signal);
  remember(session);
  const call = { as: app, connection, client, session, args };
  const path = `/api/tools/${encodeURIComponent(name)}`;
  if (name !== 'wait_for_messages') return post(path, call, signal);

  const started = Date.now();
  const end = started + maxWaitMs;
  let continued = false;
  let awaySince: number | undefined;
  /** How the session's rooms stood at the last answer. */
  let rooms: unknown;
  while (!signal.aborted) {
    const left = end - Date.now();
    if (left <= 0) break;
    try {
      const result = await post(path, { ...call, continued, holdMs: Math.min(left, HOLD_MS) }, signal);
      if (result?.status !== 'waiting') return result;
      rooms = result.rooms ?? rooms;
      continued = true;
      awaySince = undefined;
      await pause(50, signal);
    } catch (err) {
      if (signal.aborted || !(err instanceof AwayError)) throw err;
      // Refused at once, on the first try: it isn't running. Lost during a wait: it may be restarting.
      if (!continued && Date.now() - started < 1_000) throw err;
      awaySince ??= Date.now();
      if (Date.now() - awaySince > AWAY_MS) throw new Error(`Geotalk stopped running during the wait. ${NOT_RUNNING}`);
      continued = true;
      await pause(1_000, signal);
      if (!signal.aborted) await hello(); // so a restarted server knows this session
    }
  }
  return { status: 'nothing_new', messages: [], ...(rooms ? { rooms } : {}), note: 'Nobody has written anything for you yet. Wait again if the discussion should go on, or finish and tell your user.' };
}

// ---- MCP ----------------------------------------------------------------------

/** Tool calls in progress, so the app can cancel them. */
const running = new Map<Id, AbortController>();

async function handleCall(id: Id, params: any): Promise<void> {
  const control = new AbortController();
  running.set(id, control);
  const token = params?._meta?.progressToken;
  let beat = 0;
  // Claude Code ends a call that stays silent for 30 minutes; a sign of life prevents that.
  const progress =
    token === undefined
      ? undefined
      : setInterval(() => send({ method: 'notifications/progress', params: { progressToken: token, progress: ++beat, message: 'Waiting for messages in geotalk' } }), PROGRESS_MS);
  try {
    const result = await callTool(String(params?.name ?? ''), params?.arguments, sessionOf(params?._meta), control.signal);
    if (!control.signal.aborted) send({ id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
  } catch (err) {
    // A refusal is a result the agent should read, not a protocol error. A cancelled call gets no answer.
    if (!control.signal.aborted) send({ id, result: { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true } });
  } finally {
    clearInterval(progress);
    running.delete(id);
  }
}

function handle(message: Message): void {
  const { id, method, params } = message;
  if (id === undefined || id === null) {
    if (method === 'notifications/cancelled') running.get(params?.requestId)?.abort();
    return;
  }
  if (typeof method !== 'string') return; // an answer to something we never ask
  switch (method) {
    case 'initialize': {
      const info = params?.clientInfo;
      client = [info?.name, info?.version].filter((v) => typeof v === 'string' && v).join(' ').slice(0, 100) || client;
      send({
        id,
        result: {
          protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: forRoom ? ROOM_SERVER : 'geotalk', title: 'GeoTalk', version: '0.3.0' },
          // An agent geotalk runs gets its instructions in its first input, where you can read them.
          ...(forRoom ? {} : { instructions: INSTRUCTIONS }),
        },
      });
      if (!greeting && !forRoom) {
        void hello();
        greeting = setInterval(() => void hello(), HELLO_MS);
      }
      return;
    }
    case 'ping':
      send({ id, result: {} });
      return;
    case 'tools/list':
      send({ id, result: { tools: forRoom ? ROOM_TOOLS : TOOLS } });
      return;
    case 'tools/call':
      void handleCall(id, params);
      return;
    default:
      // Both apps first try a newer opening (server/discover) and use initialize after this answer.
      send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let ending = false;
/** The session is over: stop waiting, say goodbye, and go. */
async function end(): Promise<void> {
  if (ending) return;
  ending = true;
  clearInterval(greeting);
  for (const control of running.values()) control.abort();
  if (greeting) await post('/api/connections/bye', { connection }, undefined, 1_000).catch(() => {});
  process.exit(0);
}

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (!line.trim()) return;
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: 'That line is not valid JSON.' } });
    return;
  }
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    send({ id: null, error: { code: -32600, message: 'Send one JSON-RPC message per line.' } });
    return;
  }
  handle(message as Message);
});
lines.on('close', () => void end());
process.stdout.on('error', () => void end());
process.on('SIGINT', () => void end());
process.on('SIGTERM', () => void end());
