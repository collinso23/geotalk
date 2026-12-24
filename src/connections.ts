// Which app sessions are connected through the board tools, and whether each
// app may use them. Each session's MCP program (src/mcp.ts) says hello at the
// start and every 20 seconds, and goodbye at the end. No model is involved.
//
// Openings, closings, tool calls and switch changes go to their own append-only
// log, and the switches are rebuilt from it at startup. Hellos aren't logged.

import { existsSync } from 'node:fs';
import { JsonlLog, readLog } from './log.ts';
import { RoomError, type EventLog, type LoggedEvent } from './room.ts';
import { APPS, APP_LABEL, isApp, type AppKind } from './tools.ts';

/** A connection that hasn't said hello for this long is gone. */
export const EXPIRE_MS = 60_000;
/** The most time between two requests of one long wait. */
const WAIT_GAP_MS = 2_000;
const ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export interface Connection {
  id: string;
  app: AppKind;
  /** What the app calls itself, e.g. claude-code 2.1.340. */
  client: string;
  openedAt: string;
  lastTool?: string;
  lastToolAt?: string;
  /** The room it's waiting in now. */
  waitingIn?: string;
}

export interface AppConnections {
  app: AppKind;
  label: string;
  /** Your switch: may this app use the board tools? */
  on: boolean;
  open: Connection[];
  lastActiveAt: string | null;
}

/** The connections log. It is created, with a first line naming its format, when there is something to write. */
export function connectionsLog(file: string): { log: EventLog; events: LoggedEvent[] } {
  const exists = existsSync(file);
  let inner: JsonlLog | null = null;
  const log: EventLog = {
    write(type, data) {
      if (!inner) {
        inner = new JsonlLog(file);
        if (!exists) inner.write('connections.created', { format: 1 });
      }
      inner.write(type, data);
    },
  };
  return { log, events: exists ? readLog(file).events : [] };
}

export class Connections {
  private readonly open = new Map<string, Connection & { seenAt: number; waitEnding?: NodeJS.Timeout }>();
  private readonly on: Record<AppKind, boolean> = { claude: true, codex: true };
  private readonly lastActiveAt: Partial<Record<AppKind, string>> = {};
  private readonly log: EventLog;
  private readonly changed: () => void;
  private readonly now: () => number;

  constructor(options: { log: EventLog; events?: LoggedEvent[]; onChange?: () => void; now?: () => number }) {
    this.log = options.log;
    this.changed = options.onChange ?? (() => {});
    this.now = options.now ?? Date.now;
    for (const e of options.events ?? []) {
      if (!isApp(e.app)) continue;
      if (e.type === 'access.changed') this.on[e.app] = e.on !== false;
      else if (e.type === 'tool.called' && e.at) this.lastActiveAt[e.app] = e.at;
    }
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }

  /** A session is there: at its start, and again every so often. After a server restart this registers it anew. */
  hello(id: unknown, app: AppKind, client: string): void {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new RoomError('invalid', 'A connection needs an id.');
    const known = this.open.get(id);
    if (known) {
      if (known.app !== app) throw new RoomError('conflict', 'That connection belongs to another app.');
      known.seenAt = this.now();
      return;
    }
    this.open.set(id, { id, app, client, openedAt: this.stamp(), seenAt: this.now() });
    this.log.write('connection.opened', { connection: id, app, client });
    this.changed();
  }

  bye(id: unknown, reason = 'The session closed.'): void {
    const known = typeof id === 'string' ? this.open.get(id) : undefined;
    if (!known) return;
    this.open.delete(known.id);
    this.log.write('connection.closed', { connection: known.id, app: known.app, reason });
    this.changed();
  }

  /** Closes connections that stopped saying hello, e.g. after a crash. */
  expire(): void {
    for (const c of [...this.open.values()]) {
      if (this.now() - c.seenAt > EXPIRE_MS) this.bye(c.id, 'No sign of it for a minute.');
    }
  }

  /** Notes a tool call. A connection the server doesn't know (it restarted) may still call; its next hello registers it. */
  called(app: AppKind, tool: string, room: string | undefined, id: string | undefined): void {
    const at = this.stamp();
    this.lastActiveAt[app] = at;
    const known = id ? this.open.get(id) : undefined;
    if (known) {
      if (known.app !== app) throw new RoomError('conflict', 'That connection belongs to another app.');
      known.seenAt = this.now();
      known.lastTool = tool;
      known.lastToolAt = at;
    }
    this.log.write('tool.called', { app, tool, ...(room ? { room } : {}), ...(id ? { connection: id } : {}) });
    this.changed();
  }

  /** A wait request started for this session. */
  waiting(id: string | undefined, room: string | undefined): void {
    const known = id ? this.open.get(id) : undefined;
    if (!known || !room) return;
    clearTimeout(known.waitEnding);
    if (known.waitingIn === room) return;
    known.waitingIn = room;
    this.changed();
  }

  /**
   * That request ended. A long wait is many requests in a row, so with
   * `mayContinue` the session counts as waiting a moment longer, until the next
   * one comes or doesn't.
   */
  waitEnded(id: string | undefined, mayContinue: boolean): void {
    const known = id ? this.open.get(id) : undefined;
    if (!known) return;
    clearTimeout(known.waitEnding);
    const clear = () => {
      if (known.waitingIn === undefined) return;
      delete known.waitingIn;
      this.changed();
    };
    if (mayContinue) known.waitEnding = setTimeout(clear, WAIT_GAP_MS).unref();
    else clear();
  }

  /** Records something else you did about the connections, e.g. pressing Connect. */
  note(type: string, data: Record<string, unknown>): void {
    this.log.write(type, data);
  }

  setAccess(app: AppKind, on: boolean): void {
    if (this.on[app] === on) return;
    this.on[app] = on;
    this.log.write('access.changed', { app, on });
    this.changed();
  }

  /** Throws if you switched this app off. */
  checkAccess(app: AppKind): void {
    if (!this.on[app]) {
      throw new RoomError('conflict', `The user has switched geotalk off for the ${APP_LABEL[app]}. Don't try again until the user says it is back on.`);
    }
  }

  snapshot(): AppConnections[] {
    return APPS.map((app) => ({
      app,
      label: APP_LABEL[app],
      on: this.on[app],
      open: [...this.open.values()].filter((c) => c.app === app).map(({ seenAt: _seenAt, waitEnding: _waitEnding, ...c }) => c),
      lastActiveAt: this.lastActiveAt[app] ?? null,
    }));
  }
}
