// The board's HTTP side: JSON routes, live updates (Server-Sent Events) and the
// built page. server.ts runs it for real; tests run it on a temporary port with
// fake agents. It answers only this machine's own page (Host and Origin checks).

import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { basename, extname, join, resolve, sep } from 'node:path';
import type { Agent, AgentKind, AgentResume } from './agents.ts';
import { archiveSummary, readArchive, type ArchivedLog } from './archive.ts';
import { BoardRoom, type AgentSpec, type GuestSpec, type Hooks } from './board.ts';
import type { AgentInfo } from './config.ts';
import { JsonlLog, readLog } from './log.ts';
import { LOG_FORMAT, MAX_TEXT, RoomError, type AgentRecord, type Participant } from './room.ts';

export interface BoardDeps {
  runsDir: string;
  /** The built page (web/dist). */
  pageDir: string;
  agentInfo: AgentInfo[];
  limits: { defaultTurnLimit: number };
  talkOnlyArgs: Record<AgentKind, string[]>;
  /** Starts the agent process for a participant geotalk runs. */
  makeAgent: (roomId: string, participant: Participant, resume?: AgentResume) => Agent;
  /** Path, version, flags and work folder, recorded in the log when an agent joins. */
  describeAgent: (roomId: string, participantId: string, kind: AgentKind) => Partial<AgentRecord>;
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const NOT_VISIBLE = 'Each CLI adds its own system prompt, tool definitions and user-level settings/memory; those are not captured here.';
const MAX_AGENTS = 12;
const ROOM_STATUS: Record<RoomError['code'], number> = { invalid: 400, missing: 404, conflict: 409 };
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.map': 'application/json; charset=utf-8',
};
const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>GeoTalk</title>
<p>The page isn't built yet. In the geotalk folder, run <code>npm install</code>, then <code>npm run build</code>, then reload.</p>`;

export function newId(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${stamp}_${randomBytes(2).toString('hex')}`;
}

function text(value: unknown, max: number, field: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be text.`);
  if (value.length > max) throw new HttpError(400, `${field} is too long (max ${max} characters).`);
  return value;
}

function optional(value: unknown, max: number, field: string): string | undefined {
  const t = text(value, max, field).trim();
  return t ? t : undefined;
}

/** The participant a post or read is made as. */
function who(body: any): string {
  const as = text(body?.as, 40, '"as"').trim();
  if (!as) throw new HttpError(400, 'Say which participant this is for ("as").');
  return as;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function createBoard(deps: BoardDeps) {
  const rooms = new Map<string, BoardRoom>();
  const archives = new Map<string, ArchivedLog>();
  const clients = new Set<ServerResponse>();
  let allowedHosts = new Set<string>();
  let allowedOrigins = new Set<string>();

  const keepAlive = setInterval(() => {
    for (const res of clients) res.write(': keep-alive\n\n');
  }, 25_000);
  keepAlive.unref();

  function hooksFor(id: string, log: JsonlLog): Hooks {
    return {
      log,
      onChange: broadcast,
      makeAgent: (p, resume) => deps.makeAgent(id, p, resume),
      describeAgent: (pid, kind) => deps.describeAgent(id, pid, kind),
    };
  }

  function broadcast(b: BoardRoom): void {
    const payload = `data: ${JSON.stringify({ type: 'room', summary: b.summary(), room: b.snapshot() })}\n\n`;
    for (const res of clients) res.write(payload);
  }

  /** Rebuilds every current-format room in the runs folder; older formats are kept read-only. */
  function loadSaved(): { rooms: number; archived: number; notes: string[] } {
    const notes: string[] = [];
    if (!existsSync(deps.runsDir)) return { rooms: 0, archived: 0, notes };
    for (const name of readdirSync(deps.runsDir).filter((n) => n.endsWith('.jsonl')).sort()) {
      const file = join(deps.runsDir, name);
      const id = basename(name, '.jsonl');
      try {
        const { events, skipped } = readLog(file);
        if (skipped > 0) notes.push(`${name}: skipped ${skipped} unreadable line(s).`);
        const first = events[0];
        if (first?.type === 'room.created' && first.format === LOG_FORMAT) {
          rooms.set(id, BoardRoom.restore(id, events, hooksFor(id, new JsonlLog(file))));
        } else {
          archives.set(id, readArchive(id, events, skipped));
        }
      } catch (err) {
        notes.push(`Not loaded: ${name} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    return { rooms: rooms.size, archived: archives.size, notes };
  }

  function summaries() {
    return [...[...rooms.values()].map((b) => b.summary()), ...[...archives.values()].map(archiveSummary)].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }

  function agentSpec(raw: any, field: string): AgentSpec {
    const info = deps.agentInfo.find((a) => a.kind === raw?.kind);
    if (!info) throw new HttpError(400, `${field}: choose an agent (${deps.agentInfo.map((a) => a.kind).join(', ')}).`);
    if (!info.available) throw new HttpError(400, `${field}: ${info.label} was not found on this machine.`);
    const model = text(raw.model, 100, `${field} model`).trim();
    if (model && !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) throw new HttpError(400, `${field} model name has unexpected characters.`);
    return {
      kind: info.kind,
      model,
      brief: text(raw.brief, 20_000, `${field} brief`),
      id: optional(raw.id, 40, `${field} id`),
      label: optional(raw.label, 60, `${field} label`),
      parent: optional(raw.parent, 40, `${field} parent`),
    };
  }

  function createRoom(body: any): BoardRoom {
    const list: unknown[] = body?.agents ?? [];
    if (!Array.isArray(list)) throw new HttpError(400, '"agents" must be a list.');
    if (list.length > MAX_AGENTS) throw new HttpError(400, `At most ${MAX_AGENTS} agents per room.`);
    const agents = list.map((a, i) => agentSpec(a, `Agent ${i + 1}`));
    const opening = text(body?.opening, MAX_TEXT, 'Opening message');
    const title = optional(body?.title, 100, 'Title');
    const turnLimit = Number(body?.turnLimit ?? deps.limits.defaultTurnLimit);
    const id = newId();
    const b = BoardRoom.create(
      id,
      { title, settings: { turnLimit, announceLabels: body?.announceLabels !== false }, agents, notVisible: NOT_VISIBLE },
      hooksFor(id, new JsonlLog(join(deps.runsDir, `${id}.jsonl`))),
    );
    rooms.set(id, b);
    if (opening.trim()) b.post('you', opening);
    broadcast(b);
    return b;
  }

  function live(id: string): BoardRoom {
    const b = rooms.get(id);
    if (b) return b;
    if (archives.has(id)) throw new HttpError(409, 'This log is in an older format and is shown read-only.');
    throw new HttpError(404, 'No room with that id.');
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

  async function servePage(path: string, res: ServerResponse): Promise<boolean> {
    const root = resolve(deps.pageDir);
    const rel = path === '/' ? 'index.html' : path.slice(1);
    if (path !== '/' && !/^\/(assets\/)?[\w.-]+$/.test(path)) return false;
    const file = resolve(root, rel);
    if (!file.startsWith(root + sep) || !existsSync(file)) {
      if (rel !== 'index.html') return false;
      res.writeHead(503, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
      res.end(NOT_BUILT);
      return true;
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
    return true;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Only this machine's own page may talk to the server (blocks DNS-rebinding tricks).
    if (!allowedHosts.has(req.headers.host ?? '')) throw new HttpError(403, 'Unexpected Host header.');
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const path = url.pathname;

    if (req.method === 'GET' && !path.startsWith('/api/')) {
      if (await servePage(path, res)) return;
      throw new HttpError(404, 'Not found.');
    }

    if (req.method === 'GET' && path === '/api/state') {
      json(res, 200, {
        agents: deps.agentInfo,
        limits: deps.limits,
        runsDir: deps.runsDir,
        talkOnlyArgs: deps.talkOnlyArgs,
        rooms: summaries(),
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

    if (req.method === 'GET' && path === '/api/rooms') {
      json(res, 200, summaries());
      return;
    }

    if (req.method === 'POST' && path === '/api/rooms') {
      json(res, 201, createRoom(await readJson(req)).snapshot());
      return;
    }

    const one = path.match(/^\/api\/rooms\/([\w-]+)$/);
    if (req.method === 'GET' && one) {
      const b = rooms.get(one[1]);
      const a = archives.get(one[1]);
      if (!b && !a) throw new HttpError(404, 'No room with that id.');
      json(res, 200, b ? b.snapshot() : a);
      return;
    }

    const action = path.match(/^\/api\/rooms\/([\w-]+)\/(join|post|read|pause|resume|stop|limit|more)$/);
    if (req.method === 'POST' && action) {
      const body = await readJson(req);
      const b = live(action[1]);
      switch (action[2]) {
        case 'join': {
          const spec: AgentSpec | GuestSpec = body?.agent
            ? { ...agentSpec(body.agent, 'Agent'), id: optional(body.id, 40, 'id'), label: optional(body.label, 60, 'Label'), parent: optional(body.parent, 40, 'Parent') }
            : { who: body?.who, via: body?.via, id: optional(body?.id, 40, 'id'), label: optional(body?.label, 60, 'Label'), parent: optional(body?.parent, 40, 'Parent'), view: body?.view };
          if (body?.agent && body?.view !== undefined) {
            throw new HttpError(400, 'A view is for participants that connect themselves; agents geotalk runs get the conversation as text.');
          }
          json(res, 201, b.join(spec));
          return;
        }
        case 'post':
          json(res, 201, b.post(who(body), body?.text, body?.visibility ?? 'room'));
          return;
        case 'read':
          json(res, 200, b.readAs(who(body)));
          return;
        case 'pause':
          b.pause();
          break;
        case 'resume':
          b.resume(body?.turnLimit === undefined ? undefined : Number(body.turnLimit));
          break;
        case 'stop':
          b.stop();
          break;
        case 'limit':
          b.setTurnLimit(Number(body?.turnLimit));
          break;
        case 'more':
          b.runMore(Number(body?.turns));
          break;
      }
      json(res, 200, b.snapshot());
      return;
    }

    throw new HttpError(404, 'Not found.');
  }

  function handler(req: IncomingMessage, res: ServerResponse): void {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : err instanceof RoomError ? ROOM_STATUS[err.code] : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) json(res, status, { error: err instanceof Error ? err.message : String(err) });
      else res.end();
    });
  }

  return {
    handler,
    loadSaved,
    rooms,
    archives,
    /** Call once listening: requests must name this port in their Host header (and Origin, if any). */
    setPort(port: number): void {
      allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
      allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));
    },
    /** Stops replies in progress, so agent processes don't outlive the server. */
    shutdown(): void {
      clearInterval(keepAlive);
      for (const b of rooms.values()) if (b.status === 'running' || b.status === 'pausing') b.stop();
      for (const res of clients) res.end();
      clients.clear();
    },
  };
}

export type Board = ReturnType<typeof createBoard>;
