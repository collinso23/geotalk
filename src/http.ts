// The board's HTTP side: JSON routes, live updates (Server-Sent Events) and the
// built page. server.ts runs it for real; tests run it on a temporary port with
// fake agents. It answers only this machine's own page (Host and Origin checks).

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { basename, extname, join, resolve, sep } from 'node:path';
import type { Agent, AgentKind, AgentResume } from './agents.ts';
import { archiveSummary, readArchive, type ArchivedLog } from './archive.ts';
import { BoardRoom, type AgentSpec, type GuestSpec, type Hooks } from './board.ts';
import type { AgentInfo } from './config.ts';
import { Connections, connectionsLog, linkOf, type AppConnections, type Caller } from './connections.ts';
import type { Installer, Setup, Target } from './install.ts';
import { JsonlLog, readLog, type Append } from './log.ts';
import { RoomNumbers } from './numbers.ts';
import { canGoOn, isVisible, MAX_TEXT, MAX_TITLE, RoomError, SaveError, type AgentRecord, type Participant } from './room.ts';
import { addSession, APPS, isApp, isRoom, runRoomTool, runTool, SHUTDOWN, TURN_OVER, type AppKind, type ToolContext } from './tools.ts';

export interface BoardDeps {
  /** This is the test board, not the one to use every day. Only the name on the page differs. */
  testBoard?: boolean;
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
  /** The clock, for tests. */
  now?: () => number;
  /** How a line is added to a log, for tests where that fails. */
  append?: Append;
  /** Makes a room's id, for tests where one is taken. */
  newId?: () => string;
  /** Connect and Disconnect. Left out, the page can't change the apps' settings. */
  installer?: Installer;
}

/** Set while the connections log can't be written (see Connections.problem). */
export type LogProblem = Connections['problem'];

/** One app on the Connections page: its sessions, your switch, and the rooms it has joined. */
export type AppState = AppConnections & {
  sessions: KnownSession[];
  rooms: { id: string; number: number | null; title: string }[];
};

/** A session that is open or has a place in some room, with all its places, so you can tell which one it is. */
export interface KnownSession {
  link: string;
  connected: boolean;
  listening: boolean;
  lastUsedAt: string | null;
  /** Its names, the room it was last active in first. */
  places: { id: string; number: number | null; label: string }[];
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const NOT_VISIBLE =
  'Each program adds its own system prompt and a few tool definitions, which are not captured here. Your settings, instructions, skills and memories are left out, except a ~/.codex/AGENTS.md if you have one.';
const MAX_AGENTS = 12;
const ROOM_STATUS: Record<RoomError['code'], number> = { invalid: 400, missing: 404, conflict: 409 };
/** Something couldn't be saved. Not 503: that says geotalk is stopping (see src/mcp.ts). */
const NOT_SAVED = 507;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.map': 'application/json; charset=utf-8',
};
/**
 * The page shows messages as text, never as HTML. This is a second layer: the
 * browser runs only geotalk's own files, and no other site may frame the page.
 */
const PAGE_POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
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

function flag(value: unknown, otherwise: boolean, field: string): boolean {
  if (value === undefined) return otherwise;
  if (typeof value !== 'boolean') throw new HttpError(400, `${field} must be true or false.`);
  return value;
}

/** The participant a post or read is made as. */
function who(body: any): string {
  const as = text(body?.as, 40, '"as"').trim();
  if (!as) throw new HttpError(400, 'Say which participant this is for ("as").');
  return as;
}

const reasonOf = (err: unknown): string => (err instanceof SaveError ? err.detail : err instanceof Error ? err.message : String(err));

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

  /** Waits in progress (see waitForMessages): told about every room and switch change. */
  const listeners = new Set<() => void>();
  const inProgress = new Set<AbortController>();
  // These logs are in a subfolder, so loadSaved doesn't take them for rooms.
  const numbers = new RoomNumbers(join(deps.runsDir, 'board', 'rooms.jsonl'), deps.append);
  const connections = new Connections({
    ...connectionsLog(join(deps.runsDir, 'board', 'connections.jsonl'), deps.append),
    now: deps.now,
    onChange: () => {
      broadcastConnections();
      for (const fn of listeners) fn();
    },
  });
  const expiry = setInterval(() => {
    connections.expire();
    connections.retry();
  }, 10_000);
  expiry.unref();
  const tools: ToolContext = {
    rooms: () => [...rooms.values()],
    isArchived: (room) => [...archives.values()].some((a) => isRoom(a, room)),
    checkAccess: (app) => connections.checkAccess(app),
    isConnected: (app, link) => connections.isConnected(app, link),
    graceLeft: () => connections.graceLeft(),
    activity: (app, link) => connections.activity(app, link),
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };

  function placesOf(app: AppKind, link: string): KnownSession['places'] {
    const found = [...rooms.values()].flatMap(({ id, room, number }) => {
      const p = room.placeOf(app, link);
      if (!p || p.removed) return [];
      const at = [p.joinedAt, room.lastReadAt[p.id] ?? '', room.entries.findLast((e) => e.author === p.id)?.at ?? ''].sort()[2];
      return [{ at, place: { id, number, label: p.label } }];
    });
    return found.sort((a, b) => b.at.localeCompare(a.at)).map((f) => f.place);
  }

  function knownSessions({ app, open }: AppConnections): KnownSession[] {
    const placed = [...rooms.values()].flatMap((b) => b.room.participants.filter((p) => p.via === 'app' && p.who === app).map((p) => p.link));
    const links = new Set([...open.flatMap((c) => c.sessions.map((s) => s.link)), ...placed.filter((l) => l !== undefined)]);
    return [...links].map((link) => ({
      link,
      connected: connections.isConnected(app, link),
      listening: connections.activity(app, link).listening,
      lastUsedAt: connections.lastUsedAt(link),
      places: placesOf(app, link),
    }));
  }

  function appStates(): AppState[] {
    return connections.snapshot().map((c) => ({
      ...c,
      sessions: knownSessions(c),
      rooms: [...rooms.values()]
        .filter((b) => b.room.participants.some((p) => p.via === 'app' && p.who === c.app && isVisible(p)))
        .map((b) => ({ id: b.id, number: b.number, title: b.room.title || 'Untitled room' }))
        .sort((a, b) => b.id.localeCompare(a.id)),
    }));
  }

  /** Sends an update to every open page. It is made only if there is one. */
  function send(update: () => unknown): void {
    if (clients.size === 0) return;
    const line = `data: ${JSON.stringify(update())}\n\n`;
    for (const res of clients) res.write(line);
  }

  const connectionsEvent = () => ({ type: 'connections', apps: appStates(), problem: connections.problem });

  function broadcastConnections(): void {
    send(connectionsEvent);
  }

  const fileOf = (id: string) => join(deps.runsDir, `${id}.jsonl`);

  function hooksFor(id: string): Hooks {
    return {
      log: new JsonlLog(fileOf(id), deps.append),
      onChange: broadcast,
      onLive: broadcastLive,
      makeAgent: (p, resume) => deps.makeAgent(id, p, resume),
      describeAgent: (pid, kind) => deps.describeAgent(id, pid, kind),
    };
  }

  function broadcast(b: BoardRoom): void {
    if (rooms.get(b.id) !== b) return; // still being made or rebuilt, or given up
    send(() => ({ type: 'room', summary: b.summary(), room: b.snapshot() }));
    for (const fn of listeners) fn();
  }

  function broadcastLive(b: BoardRoom): void {
    if (rooms.get(b.id) === b) send(() => ({ type: 'live', live: b.live() }));
  }

  /** Rebuilds every room in the runs folder that geotalk can go on with (see canGoOn). The others are kept read-only. */
  function loadSaved(): { rooms: number; archived: number; notes: string[] } {
    const notes: string[] = [];
    if (!existsSync(deps.runsDir)) return { rooms: 0, archived: 0, notes };
    for (const name of readdirSync(deps.runsDir).filter((n) => n.endsWith('.jsonl')).sort()) {
      const file = join(deps.runsDir, name);
      const id = basename(name, '.jsonl');
      try {
        const { events, skipped } = readLog(file);
        if (events.length === 0 && skipped === 0) throw new Error('making this room was never finished');
        if (skipped > 0) notes.push(`${name}: skipped ${skipped} unreadable line(s).`);
        if (canGoOn(events)) {
          const b = BoardRoom.restore(id, events, hooksFor(id));
          if (!b.room.participant('you')) throw new Error('making this room was never finished');
          b.startOff();
          if (b.blocked) notes.push(`${name}: can't be saved (${b.blocked.reason}).`);
          rooms.set(id, b);
        } else {
          archives.set(id, readArchive(id, events, skipped));
        }
      } catch (err) {
        notes.push(`Not loaded: ${name} (${reasonOf(err)})`);
      }
    }
    // Rooms without a number get one, in the order they were made.
    const made = (r: BoardRoom | ArchivedLog) => (r instanceof BoardRoom ? r.room.createdAt : (r.createdAt ?? ''));
    const all = [...rooms.values(), ...archives.values()].sort((a, b) => made(a).localeCompare(made(b)) || a.id.localeCompare(b.id));
    for (const r of all) {
      try {
        r.number = numbers.of(r.id);
      } catch (err) {
        notes.push(`${r.id}: ${reasonOf(err)}`); // shown without a number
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
    if (!info.available) throw new HttpError(400, `${field}: ${info.problem ?? `${info.label} was not found on this machine.`}`);
    const model = text(raw.model, 100, `${field} model`).trim();
    if (model && !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) throw new HttpError(400, `${field} model name has unexpected characters.`);
    const problem = info.models.find((m) => m.id === model)?.problem;
    if (problem) throw new HttpError(400, `${field}: ${problem}`);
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
    const title = optional(body?.title, MAX_TITLE, 'Title');
    const turnLimit = Number(body?.turnLimit ?? deps.limits.defaultTurnLimit);
    const anonymous = flag(body?.anonymous, true, '"anonymous"');
    const id = reserve();
    let b: BoardRoom | undefined;
    try {
      const number = numbers.of(id); // first, so a room can't be there without one
      b = BoardRoom.create(
        id,
        { title, settings: { turnLimit, announceLabels: body?.announceLabels !== false, anonymous }, agents, notVisible: NOT_VISIBLE },
        hooksFor(id),
      );
      b.number = number;
      if (opening.trim()) b.post('you', opening);
    } catch (err) {
      // There is no such room, so its number stays unused and the file goes, which reserve() made just now.
      b?.giveUp('making this room failed');
      try {
        rmSync(fileOf(id), { force: true });
      } catch {
        // the next start may then list what there is of it
      }
      throw err instanceof SaveError ? new SaveError("Geotalk couldn't save the new room, so it wasn't made.", err) : err;
    }
    rooms.set(id, b);
    broadcast(b);
    return b;
  }

  /** Makes the empty log of a new room and returns its id. An id that has a file already is left alone, and another one is taken. */
  function reserve(): string {
    for (let tries = 0; tries < 100; tries++) {
      const id = (deps.newId ?? newId)();
      if (rooms.has(id) || archives.has(id)) continue;
      try {
        mkdirSync(deps.runsDir, { recursive: true });
        closeSync(openSync(fileOf(id), 'wx')); // fails if it exists
        return id;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw new SaveError("Geotalk couldn't make a file for the new room.", err);
      }
    }
    throw new HttpError(500, "Geotalk couldn't find a free id for the new room.");
  }

  /**
   * Your Try again for a room that couldn't be saved. A second one is built from
   * its log, and takes its place only once it is whole and can be saved.
   */
  async function tryAgain(id: string): Promise<BoardRoom> {
    await live(id).settled(); // an agent that was cut off is gone first
    const old = live(id);
    if (!old.blocked) return old;
    let events;
    try {
      events = readLog(fileOf(id)).events;
    } catch (err) {
      throw new SaveError("Geotalk can't read this room's log.", err);
    }
    if (!canGoOn(events)) throw new SaveError("This room's log is damaged, so geotalk doesn't go on with it.", 'Its first line is missing or changed.');
    const b = BoardRoom.restore(id, events, hooksFor(id), 'retry');
    b.takeOver(old);
    rooms.set(id, b);
    broadcast(b);
    return b;
  }

  function live(id: string): BoardRoom {
    const b = rooms.get(id);
    if (b) return b;
    const log = archives.get(id);
    if (log) throw new HttpError(409, log.newer ? 'This room needs a newer geotalk, so it is shown read-only.' : 'This log is in an older format and is shown read-only.');
    throw new HttpError(404, 'No room with that id.');
  }

  function appOf(value: unknown): AppKind {
    if (!isApp(value)) throw new HttpError(400, `The app must be one of: ${APPS.join(', ')}.`);
    return value;
  }

  /** Which program and session a request from src/mcp.ts comes from. Connections checks the ids. */
  function callerOf(body: any): Caller {
    return { app: appOf(body?.as), connection: body?.connection, client: text(body?.client, 100, 'client'), session: body?.session };
  }

  /** Runs one board tool for an app's MCP program. A wait ends when the program goes away. */
  async function callTool(name: string, body: any, res: ServerResponse): Promise<unknown> {
    const caller = callerOf(body);
    // The log names a room by its long id, whatever the agent called it.
    const asked = body?.args?.room;
    const room = [...rooms.values(), ...archives.values()].find((r) => isRoom(r, asked))?.id ?? (asked === undefined ? undefined : String(asked).slice(0, 100));
    // A long wait arrives as many short ones; only the first is a call by the agent.
    if (body?.continued !== true) connections.called(caller, name, room);
    const gone = new AbortController();
    inProgress.add(gone);
    res.on('close', () => gone.abort());
    const waits = name === 'wait_for_messages';
    const waitEnded = waits ? connections.listening(caller) : undefined;
    let held = true;
    try {
      const result = await runTool({ name, app: caller.app, args: body?.args, link: linkOf(caller), connection: caller.connection, signal: gone.signal, holdMs: Number(body?.holdMs ?? 0) || 0, continued: body?.continued === true }, tools);
      held = result.status === 'waiting';
      return result;
    } catch (err) {
      held = false;
      // A cancelled wait isn't a refusal.
      if ((err instanceof RoomError || err instanceof SaveError) && !gone.signal.aborted) {
        const as = body?.args?.as;
        const why = err instanceof SaveError ? err.detail : err.why;
        connections.refused(caller, name, err.message, room, { ...(typeof as === 'string' ? { asked: as.slice(0, 140) } : {}), ...(why ? { why } : {}) });
      }
      throw err;
    } finally {
      inProgress.delete(gone);
      waitEnded?.(held && !gone.signal.aborted);
      if (name !== 'list_rooms') broadcastConnections(); // it may have joined a room
    }
  }

  /** Runs one of geotalk's tools for an agent geotalk runs. The key says whose turn it is, and is good for nothing else. */
  function callRoomTool(name: string, body: any): Record<string, unknown> {
    for (const b of rooms.values()) {
      const me = b.toolCall(body?.key);
      if (me) return runRoomTool(b, me, name, body?.args, tools);
    }
    throw new HttpError(409, TURN_OVER);
  }

  async function setups(): Promise<Setup[]> {
    return deps.installer ? Promise.all(APPS.map((app) => (deps.installer as Installer).status(app))) : [];
  }

  function installer(): Installer {
    if (!deps.installer) throw new HttpError(409, "This board can't change the apps' settings.");
    return deps.installer;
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
      res.writeHead(503, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'Content-Security-Policy': PAGE_POLICY });
      res.end(NOT_BUILT);
      return true;
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': PAGE_POLICY,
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
        testBoard: deps.testBoard === true,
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
      // Sent first, so a page knows the sessions from the start and after a dropped connection.
      res.write(`data: ${JSON.stringify(connectionsEvent())}\n\n`);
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

    const tool = path.match(/^\/api\/tools\/([a-z_]+)$/);
    if (req.method === 'POST' && tool) {
      json(res, 200, await callTool(tool[1], await readJson(req), res));
      return;
    }

    const inTurn = path.match(/^\/api\/turn\/([a-z_]+)$/);
    if (req.method === 'POST' && inTurn) {
      json(res, 200, callRoomTool(inTurn[1], await readJson(req)));
      return;
    }

    if (req.method === 'GET' && path === '/api/connections') {
      const setup = await setups(); // this takes a moment, so the live part is read after it
      json(res, 200, { apps: appStates(), setup });
      return;
    }

    if (req.method === 'POST' && (path === '/api/connections/hello' || path === '/api/connections/bye')) {
      const body = await readJson(req);
      if (path.endsWith('/bye')) connections.bye(body?.connection);
      else connections.hello(callerOf(body), body?.sessions);
      json(res, 200, {});
      return;
    }

    const forApp = path.match(/^\/api\/connections\/([a-z]+)\/(access|preview|connect|disconnect)$/);
    if (req.method === 'POST' && forApp) {
      const body = await readJson(req);
      const app = appOf(forApp[1]);
      const target: Target = { scope: body?.scope, folder: optional(body?.folder, 500, 'Folder') };
      switch (forApp[2]) {
        case 'access':
          if (typeof body?.on !== 'boolean') throw new HttpError(400, '"on" must be true or false.');
          connections.setAccess(app, body.on);
          json(res, 200, { apps: appStates() });
          return;
        case 'preview':
          json(res, 200, installer().preview(app, body?.action === 'disconnect' ? 'disconnect' : 'connect', target));
          return;
        case 'connect':
        case 'disconnect': {
          const setup = forApp[2] === 'connect' ? await installer().connect(app, target) : await installer().disconnect(app, target);
          connections.note(forApp[2] === 'connect' ? 'app.connected' : 'app.disconnected', { app, ...target });
          json(res, 200, setup);
          return;
        }
      }
    }

    const one = path.match(/^\/api\/rooms\/([\w-]+)$/);
    if (req.method === 'GET' && one) {
      const b = rooms.get(one[1]);
      const a = archives.get(one[1]);
      if (!b && !a) throw new HttpError(404, 'No room with that id.');
      json(res, 200, b ? b.snapshot() : a);
      return;
    }

    const action = path.match(/^\/api\/rooms\/([\w-]+)\/(join|post|share|read|rename|pause|resume|stop|stop-reply|limit|more|app-limit|approve-changes|remove|let-back|try-again)$/);
    if (req.method === 'POST' && action) {
      const body = await readJson(req);
      const b = live(action[1]);
      switch (action[2]) {
        case 'join': {
          if (body?.session !== undefined) {
            const link = text(body.session, 64, 'session');
            const app = connections.appOf(link);
            if (!app) throw new HttpError(409, "That session isn't connected any more.");
            if (b.room.placeOf(app, link)?.removed) throw new HttpError(409, 'You removed that session from this room. Press "Let back in" beside its name.');
            const place = b.room.placeOf(app, link);
            if (place && !place.temp) throw new HttpError(409, 'That session is already in this room.');
            json(res, 201, addSession(b, { app, link }));
            broadcastConnections();
            return;
          }
          const spec: AgentSpec | GuestSpec = body?.agent
            ? { ...agentSpec(body.agent, 'Agent'), id: optional(body.id, 40, 'id'), label: optional(body.label, 60, 'Label'), parent: optional(body.parent, 40, 'Parent') }
            : { who: body?.who, via: body?.via, id: optional(body?.id, 40, 'id'), label: optional(body?.label, 60, 'Label'), parent: optional(body?.parent, 40, 'Parent'), view: body?.view };
          if (body?.agent && body?.view !== undefined) {
            throw new HttpError(400, 'A view is for participants that connect themselves; agents geotalk runs get the conversation as text.');
          }
          json(res, 201, b.join(spec));
          broadcastConnections();
          return;
        }
        case 'post':
          json(res, 201, b.post(who(body), body?.text, body?.visibility ?? 'room', { to: body?.to, request: optional(body?.request, 64, 'request') }));
          return;
        case 'share':
          json(res, 201, b.share(body?.entry, body?.text, optional(body?.request, 64, 'request')));
          return;
        case 'read':
          json(res, 200, b.readAs(who(body)));
          return;
        case 'try-again':
          json(res, 200, (await tryAgain(b.id)).snapshot());
          return;
        case 'rename':
          b.rename(body?.title);
          break;
        case 'pause':
          b.pause();
          break;
        case 'resume':
          b.resume(body?.turnLimit === undefined ? undefined : Number(body.turnLimit));
          break;
        case 'stop':
          b.stop();
          break;
        case 'stop-reply':
          b.stopReply();
          break;
        case 'limit':
          b.setTurnLimit(Number(body?.turnLimit));
          break;
        case 'more':
          b.runMore(Number(body?.turns));
          break;
        case 'app-limit':
          b.setAppPostLimit(Number(body?.limit));
          break;
        case 'approve-changes':
          b.setApproveChanges(body?.on);
          break;
        case 'remove':
          b.remove(body?.participant);
          broadcastConnections();
          break;
        case 'let-back':
          b.letBack(body?.participant);
          broadcastConnections();
          break;
      }
      json(res, 200, b.snapshot());
      return;
    }

    throw new HttpError(404, 'Not found.');
  }

  let stopping = false;

  function handler(req: IncomingMessage, res: ServerResponse): void {
    if (stopping) {
      // An open connection can still bring requests; answering them would hold up the stop.
      res.setHeader('Connection', 'close');
      json(res, 503, { error: 'Geotalk is stopping.' });
      return;
    }
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : err instanceof RoomError ? ROOM_STATUS[err.code] : err instanceof SaveError ? NOT_SAVED : 500;
      if (status === 500) console.error(err);
      if (err instanceof SaveError) console.error(`${err.message} ${err.detail}`);
      if (res.destroyed) return; // the caller is gone, e.g. a cancelled wait
      if (!res.headersSent) json(res, status, { error: err instanceof Error ? err.message : String(err) });
      else res.end();
    });
  }

  return {
    handler,
    loadSaved,
    rooms,
    archives,
    connections,
    /** Tells open pages that something in `agentInfo` is different now. */
    agentsChanged(): void {
      send(() => ({ type: 'agents', agents: deps.agentInfo }));
    },
    /** Call once listening: requests must name this port in their Host header (and Origin, if any). */
    setPort(port: number): void {
      connections.started();
      allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
      allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));
    },
    /**
     * Cuts off replies in progress and leaves their rooms paused. Resolves when
     * their programs are gone and their logs complete, so nothing outlives the server.
     */
    async shutdown(): Promise<void> {
      stopping = true;
      clearInterval(keepAlive);
      clearInterval(expiry);
      for (const call of inProgress) call.abort(SHUTDOWN);
      for (const b of rooms.values()) {
        try {
          b.suspend();
        } catch (err) {
          b.giveUp(reasonOf(err)); // its reply still has to end
        }
      }
      for (const res of clients) res.end();
      clients.clear();
      await Promise.allSettled([...rooms.values()].map((b) => b.settled()));
      connections.stopped(); // last, so the line means that everything before it was done
    },
  };
}

export type Board = ReturnType<typeof createBoard>;
