// Local web server: serves the board page, runs conversations, and streams
// updates to the page with Server-Sent Events. Listens on 127.0.0.1 only.

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { CLAUDE_TALK_ONLY_ARGS, CODEX_TALK_ONLY_ARGS, ClaudeAgent, CodexAgent, EchoAgent, type Agent, type AgentKind } from './agents.ts';
import { Conversation, type Hooks, type Settings, type Slot, type SlotSettings } from './board.ts';
import { CODEX_FROM, describeAgents, loadConfig, PROJECT_ROOT } from './config.ts';
import { JsonlLog, readLog } from './log.ts';

const config = loadConfig();
const agentInfo = describeAgents(config);
const conversations = new Map<string, Conversation>();
const clients = new Set<ServerResponse>();
const SLOTS: Slot[] = ['A', 'B'];
const TALK_ONLY_ARGS: Record<AgentKind, string[]> = { claude: CLAUDE_TALK_ONLY_ARGS, codex: CODEX_TALK_ONLY_ARGS, echo: [] };

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---- conversations --------------------------------------------------------

function newId(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${stamp}_${randomBytes(2).toString('hex')}`;
}

function makeAgent(conversationId: string) {
  return (slot: Slot, s: SlotSettings, sessionId?: string): Agent => {
    // The same folder every time: Claude Code files its sessions by working folder,
    // so resuming after a restart needs the folder the session started in.
    const cwd = join(config.workRoot, conversationId, slot);
    mkdirSync(cwd, { recursive: true });
    const info = agentInfo.find((a) => a.kind === s.kind);
    if (s.kind !== 'echo' && !info?.available) {
      throw new Error(`${info?.label ?? s.kind} was not found on this machine.`);
    }
    switch (s.kind) {
      case 'claude':
        return new ClaudeAgent(config.claudePath as string, cwd, s.model, config.turnTimeoutMs, sessionId);
      case 'codex':
        return new CodexAgent(config.codexPath as string, cwd, s.model, config.turnTimeoutMs, sessionId);
      case 'echo':
        return new EchoAgent();
    }
  };
}

function hooksFor(id: string, log: JsonlLog): Hooks {
  return { log, onChange: (c) => broadcast(c), makeAgent: makeAgent(id), maxTurnLimit: config.maxTurnLimit };
}

/** Rebuilds every conversation in the runs folder, so the board shows them after a restart. */
function loadSavedConversations(): number {
  if (!existsSync(config.runsDir)) return 0;
  let loaded = 0;
  for (const name of readdirSync(config.runsDir).filter((n) => n.endsWith('.jsonl')).sort()) {
    const file = join(config.runsDir, name);
    const id = basename(name, '.jsonl');
    try {
      const { events, skipped } = readLog(file);
      const c = Conversation.restore(id, events, hooksFor(id, new JsonlLog(file)));
      if (skipped > 0) console.warn(`  ${name}: skipped ${skipped} unreadable line(s).`);
      conversations.set(id, c);
      loaded += 1;
    } catch (err) {
      console.warn(`  Not loaded: ${name} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return loaded;
}

function text(value: unknown, max: number, field: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be text.`);
  if (value.length > max) throw new HttpError(400, `${field} is too long (max ${max} characters).`);
  return value;
}

function parseCreate(body: any): { settings: Settings; opening: string } {
  const slots = {} as Record<Slot, SlotSettings>;
  for (const slot of SLOTS) {
    const s = body?.slots?.[slot] ?? {};
    const info = agentInfo.find((a) => a.kind === s.kind);
    if (!info) throw new HttpError(400, `Choose an agent for ${slot}.`);
    if (!info.available) throw new HttpError(400, `${info.label} was not found on this machine.`);
    const model = text(s.model, 100, `Agent ${slot} model`).trim();
    if (model && !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) throw new HttpError(400, `Agent ${slot} model name has unexpected characters.`);
    slots[slot] = { kind: info.kind, model, brief: text(s.brief, 20_000, `Agent ${slot} brief`) };
  }
  const firstSpeaker: Slot = body?.firstSpeaker === 'B' ? 'B' : 'A';
  const turnLimit = Number(body?.turnLimit ?? config.defaultTurnLimit);
  const announceLabels = body?.announceLabels !== false;
  const opening = text(body?.opening, 50_000, 'Opening message');
  return { settings: { slots, firstSpeaker, turnLimit, announceLabels }, opening };
}

function createConversation(body: unknown): Conversation {
  const { settings, opening } = parseCreate(body);
  if (!opening.trim()) throw new HttpError(400, 'Write an opening message first.');
  const id = newId();
  const log = new JsonlLog(join(config.runsDir, `${id}.jsonl`));
  let conversation: Conversation;
  try {
    conversation = new Conversation(id, settings, hooksFor(id, log));
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  log.write('conversation.created', {
    id,
    agents: Object.fromEntries(
      SLOTS.map((slot) => {
        const info = agentInfo.find((a) => a.kind === settings.slots[slot].kind);
        return [slot, { kind: info?.kind, path: info?.path, version: info?.version, talkOnlyArgs: TALK_ONLY_ARGS[settings.slots[slot].kind], workDir: join(config.workRoot, id, slot) }];
      }),
    ),
    notVisible: 'Each CLI adds its own system prompt, tool definitions and user-level settings/memory; those are not captured here.',
  });
  conversations.set(id, conversation);
  conversation.start(opening);
  return conversation;
}

function find(id: string): Conversation {
  const c = conversations.get(id);
  if (!c) throw new HttpError(404, 'No conversation with that id.');
  return c;
}

// ---- server-sent events ---------------------------------------------------

function send(res: ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function broadcast(c: Conversation): void {
  const payload = { type: 'conversation', conversation: c.snapshot() };
  for (const res of clients) send(res, payload);
}

setInterval(() => {
  for (const res of clients) res.write(': keep-alive\n\n');
}, 25_000).unref();

// ---- HTTP -----------------------------------------------------------------

const allowedHosts = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`]);
const allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));
const STATIC: Record<string, string> = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.has(origin)) throw new HttpError(403, 'Requests from other sites are refused.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'The request body is not valid JSON.');
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Only this machine's own page may talk to the server (blocks DNS-rebinding tricks).
  if (!allowedHosts.has(req.headers.host ?? '')) throw new HttpError(403, 'Unexpected Host header.');
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const path = url.pathname;

  if (req.method === 'GET' && STATIC[path]) {
    const file = STATIC[path];
    const body = await readFile(join(PROJECT_ROOT, 'public', file));
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
    return;
  }

  if (req.method === 'GET' && path === '/api/state') {
    json(res, 200, {
      agents: agentInfo,
      limits: { defaultTurnLimit: config.defaultTurnLimit, maxTurnLimit: config.maxTurnLimit },
      runsDir: config.runsDir,
      talkOnlyArgs: TALK_ONLY_ARGS,
      conversations: [...conversations.values()].map((c) => c.snapshot()),
    });
    return;
  }

  if (req.method === 'GET' && path === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (req.method === 'POST' && path === '/api/conversations') {
    const c = createConversation(await readJson(req));
    json(res, 201, c.snapshot());
    return;
  }

  const action = path.match(/^\/api\/conversations\/([\w-]+)\/(pause|resume|stop|interject|limit)$/);
  if (req.method === 'POST' && action) {
    const body = await readJson(req);
    const c = find(action[1]);
    try {
      switch (action[2]) {
        case 'pause':
          c.pause();
          break;
        case 'resume':
          c.resume(body.turnLimit === undefined ? undefined : Number(body.turnLimit));
          break;
        case 'stop':
          c.stop();
          break;
        case 'interject':
          c.interject(text(body.text, 50_000, 'Message'));
          break;
        case 'limit':
          c.setTurnLimit(Number(body.turnLimit));
          break;
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(409, err instanceof Error ? err.message : String(err));
    }
    json(res, 200, c.snapshot());
    return;
  }

  throw new HttpError(404, 'Not found.');
}

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) json(res, status, { error: err instanceof Error ? err.message : String(err) });
    else res.end();
  });
});

const loadedCount = loadSavedConversations();

server.listen(config.port, '127.0.0.1', () => {
  console.log(`GeoTalk board: http://127.0.0.1:${config.port}`);
  for (const a of agentInfo.filter((x) => x.kind !== 'echo')) {
    const from = a.from ? `, from ${a.from}` : '';
    console.log(`  ${a.label}: ${a.available ? `${a.version} (${a.path}${from})` : a.path ? `did not run (${a.path}${from})` : 'not found'}`);
    if (a.kind !== 'codex') continue;
    // The other copies the search found, so an old build left behind is easy to spot.
    for (const c of config.codexSearch.candidates.filter((x) => x !== config.codexSearch.chosen)) {
      console.log(`    Not used: ${c.version ?? 'did not run'} (${c.path}, from ${CODEX_FROM[c.source]})`);
    }
  }
  console.log(`  Logs: ${config.runsDir} (${loadedCount} saved conversation(s) loaded)`);
});

function shutdown(): void {
  for (const c of conversations.values()) {
    if (c.status === 'running' || c.status === 'pausing') c.stop();
  }
  server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
