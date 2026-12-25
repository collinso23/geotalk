// Which app sessions are connected through the board tools, and whether each
// app may use them. Each app's MCP program (src/mcp.ts) says hello at the
// start and every 20 seconds, and goodbye at the end. No model is involved.
//
// A connection is one such program. A session is one conversation in the app:
// usually one per connection, but two programs can serve the same session, and
// Codex names the session only with each tool call. A session's link is its own
// id, or its connection's id when the app doesn't give one.
//
// Openings, closings, tool calls (also refused ones), switch changes and the
// server's own starts and stops go to their own append-only log, and the
// switches are rebuilt from it at startup. Hellos aren't logged.

import { randomUUID } from 'node:crypto';
import { openLog, type Append } from './log.ts';
import { RoomError, SaveError, type EventLog, type LoggedEvent } from './room.ts';
import { APPS, APP_LABEL, isApp, isSessionId, type Activity, type AppKind } from './tools.ts';

/** A connection that hasn't said hello for this long is gone. */
export const EXPIRE_MS = 60_000;
/** The most time between two requests of one long wait. */
const WAIT_GAP_MS = 2_000;
const MAX_SESSIONS = 50;

/** Who a request from src/mcp.ts comes from. */
export interface Caller {
  app: AppKind;
  connection: string;
  /** What the app calls itself, e.g. claude-code 2.1.340. */
  client?: string;
  /** The app's own session id, if it gives one. */
  session?: string;
}

export const linkOf = (c: Caller): string => c.session ?? c.connection;

/** One session of an app, as the page shows it. */
export interface Session {
  link: string;
  lastTool?: string;
  lastToolAt?: string;
  /** Waiting for messages now. */
  listening: boolean;
}

export interface Connection {
  id: string;
  app: AppKind;
  client: string;
  openedAt: string;
  sessions: Session[];
}

/** The last run didn't stop cleanly, or this one couldn't save that it started. Either way, geotalk may not know that you switched an app off. */
export type OffBecause = 'unclean stop' | 'start not saved';

export interface AppConnections {
  app: AppKind;
  label: string;
  /** Your switch: may this app use the board tools? */
  on: boolean;
  /** Why geotalk switched it off itself when it started, until you switch it on. */
  offBecause?: OffBecause;
  open: Connection[];
  lastActiveAt: string | null;
}

/** The connections log. */
export const connectionsLog = (file: string, add?: Append) => openLog(file, 'connections.created', add);

export class Connections {
  private readonly open = new Map<string, Connection & { seenAt: number }>();
  /** Each session's last tool call, kept across restarts: it shows which sessions have used geotalk. */
  private readonly lastCalls = new Map<string, { tool: string; at: string }>();
  /** When each session last did something here, in ms: a tool call, or the end of a wait. */
  private readonly lastUsed = new Map<string, number>();
  private readonly on: Record<AppKind, boolean> = { claude: true, codex: true };
  private readonly lastActiveAt: Partial<Record<AppKind, string>> = {};
  private readonly log: EventLog;
  private readonly changed: () => void;
  private readonly now: () => number;
  private readonly startedAt: number;
  /** Names this run of the server in the log, from its start to its stop. */
  private readonly run = randomUUID().slice(0, 8);
  private running = false;
  /** The run before this one has a start in the log and no stop. */
  private readonly wasCutOff: boolean;
  private readonly offBecause: Partial<Record<AppKind, OffBecause>> = {};
  /** Lines about things that happened but couldn't be saved yet, oldest first. They go before any other. */
  private readonly owed: { type: string; data: Record<string, unknown> }[] = [];
  /** Set while this log can't be written. `reason` is for you only. */
  problem: { at: string; reason: string } | null = null;

  constructor(options: { log: EventLog; events?: LoggedEvent[]; onChange?: () => void; now?: () => number }) {
    this.log = options.log;
    this.changed = options.onChange ?? (() => {});
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.wasCutOff = options.events?.findLast((e) => e.type === 'server.started' || e.type === 'server.stopped')?.type === 'server.started';
    for (const e of options.events ?? []) {
      if (!isApp(e.app)) continue;
      if (e.type === 'access.changed') this.on[e.app] = e.on !== false;
      else if (e.type === 'tool.called' && e.at) {
        this.lastActiveAt[e.app] = e.at;
        const link = e.session ?? e.connection;
        if (typeof link === 'string') {
          this.lastCalls.set(link, { tool: String(e.tool), at: e.at });
          this.lastUsed.set(link, Date.parse(e.at));
        }
      }
    }
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }

  /** Writes a line that must be saved before what it says counts, after those still owed. Throws a SaveError if it can't be. */
  private save(type: string, data: Record<string, unknown>): void {
    const had = this.problem;
    try {
      while (this.owed.length > 0) {
        this.log.write(this.owed[0].type, this.owed[0].data);
        this.owed.shift();
      }
      this.log.write(type, data);
    } catch (err) {
      const error = new SaveError("Geotalk can't write its connections log, so it refused this. The user can see why on the geotalk page.", err);
      this.problem = { at: had?.at ?? this.stamp(), reason: error.detail };
      if (!had) this.changed();
      throw error;
    }
    this.problem = null;
    if (had) this.changed();
  }

  /** Records something that is so whether or not it can be saved. If it can't, that is made up for later. */
  note(type: string, data: Record<string, unknown>): void {
    try {
      this.save(type, data);
    } catch {
      this.owed.push({ type, data: { at: new Date().toISOString(), ...data } });
    }
  }

  /** While the log can't be written: tries again. */
  retry(): void {
    if (!this.problem) return;
    try {
      this.save('log.writable', {});
    } catch {
      // still not
    }
  }

  /**
   * The server takes requests from now on. Every session then opens again, so
   * without this line a restart looks like many new sessions.
   *
   * After a run that didn't stop cleanly, the apps stay switched off until you
   * switch them on: you may have switched one off when that couldn't be saved.
   *
   * If the start itself can't be saved, the apps are off too, and the switches
   * do nothing until it is (see setAccess). So a run that never got into the log
   * can't have changed anything, and the next start may go by the last one that did.
   */
  started(): void {
    if (this.running) return;
    this.running = true;
    this.note('server.started', { run: this.run, pid: process.pid });
    const why: OffBecause | undefined = this.wasCutOff ? 'unclean stop' : this.problem ? 'start not saved' : undefined;
    for (const app of APPS) if (why && this.on[app]) this.switchOff(app, why);
  }

  /** The server is stopping. Not recorded while something is owed: the next start then counts this as no clean stop. */
  stopped(): void {
    if (!this.running) return;
    this.running = false;
    try {
      this.save('server.stopped', { run: this.run });
    } catch {
      // the next start sees that it is missing
    }
  }

  /**
   * A connection is there. One the server doesn't know yet (it restarted, or
   * heard nothing for a while) is listed anew.
   */
  private seen(c: Caller): Connection {
    if (!isSessionId(c.connection)) throw new RoomError('invalid', "This call doesn't say which session it comes from. Ask the user to restart this app.");
    if (c.session !== undefined && !isSessionId(c.session)) throw new RoomError('invalid', "That isn't a session id.");
    let known = this.open.get(c.connection);
    if (known && known.app !== c.app) throw new RoomError('conflict', 'That connection belongs to another app.');
    if (!known) {
      known = { id: c.connection, app: c.app, client: c.client || 'unknown client', openedAt: this.stamp(), seenAt: 0, sessions: [] };
      this.open.set(known.id, known);
      this.note('connection.opened', { connection: known.id, app: known.app, client: known.client, ...(c.session ? { session: c.session } : {}) });
      this.changed();
    }
    known.seenAt = this.now();
    return known;
  }

  private session(c: Caller): Session {
    const known = this.seen(c);
    const link = linkOf(c);
    let session = known.sessions.find((s) => s.link === link);
    if (!session) {
      const last = this.lastCalls.get(link);
      session = { link, listening: false, ...(last ? { lastTool: last.tool, lastToolAt: last.at } : {}) };
      known.sessions.push(session);
      if (known.sessions.length > MAX_SESSIONS) known.sessions.shift();
      this.changed();
    }
    return session;
  }

  /** A program is there: at its start, and again every so often. It names the sessions it knows of. */
  hello(c: Caller, sessions: unknown = []): void {
    if (!Array.isArray(sessions) || sessions.length > MAX_SESSIONS) throw new RoomError('invalid', '"sessions" must be a short list of session ids.');
    this.seen({ ...c, session: sessions[0] });
    for (const session of sessions) this.session({ ...c, session });
    // Without a session id, the connection stands for the session.
    if (sessions.length === 0 && this.lastCalls.has(c.connection)) this.session(c);
  }

  bye(id: unknown, reason = 'The session closed.'): void {
    const known = typeof id === 'string' ? this.open.get(id) : undefined;
    if (!known) return;
    this.open.delete(known.id);
    this.note('connection.closed', { connection: known.id, app: known.app, reason });
    this.changed();
  }

  /** Closes connections that stopped saying hello, e.g. after a crash. */
  expire(): void {
    for (const c of [...this.open.values()]) {
      if (this.now() - c.seenAt > EXPIRE_MS) this.bye(c.id, 'No sign of it for a minute.');
    }
  }

  /** Notes a tool call by the agent. The log says whether the app gave a session id. A call that can't be logged is refused. */
  called(c: Caller, tool: string, room?: string): void {
    const session = this.session(c);
    this.save('tool.called', { app: c.app, tool, ...(room ? { room } : {}), connection: c.connection, ...(c.session ? { session: c.session } : {}) });
    const at = this.stamp();
    this.lastActiveAt[c.app] = at;
    this.lastCalls.set(session.link, { tool, at });
    this.lastUsed.set(session.link, this.now());
    session.lastTool = tool;
    session.lastToolAt = at;
    this.changed();
  }

  /**
   * Notes that a call was refused: the words the agent got (`reason`), and in
   * `more` the place it asked for and the real reason, if those words leave it
   * out. Its `called` line comes first. The text of a post is never logged here.
   */
  refused(c: Caller, tool: string, reason: string, room?: string, more: { asked?: string; why?: string } = {}): void {
    this.note('tool.refused', { app: c.app, tool, ...(room ? { room } : {}), reason, ...more, connection: c.connection, ...(c.session ? { session: c.session } : {}) });
  }

  /** Requests of waits in progress, and the pause between two of them. */
  private readonly waits = new WeakMap<Session, { count: number; ending?: NodeJS.Timeout }>();

  /**
   * A wait request started for this session. Call the result when it ends. A
   * long wait is many requests in a row, so with `mayContinue` the session
   * counts as listening a moment longer, until the next one comes or doesn't.
   */
  listening(c: Caller): (mayContinue: boolean) => void {
    const session = this.session(c);
    const wait = this.waits.get(session) ?? { count: 0 };
    this.waits.set(session, wait);
    wait.count += 1;
    clearTimeout(wait.ending);
    const set = (on: boolean) => {
      if (session.listening === on) return;
      session.listening = on;
      if (!on) this.lastUsed.set(session.link, this.now()); // it now has something to answer
      this.changed();
    };
    set(true);
    return (mayContinue) => {
      wait.count -= 1;
      if (wait.count > 0) return;
      if (mayContinue) wait.ending = setTimeout(() => set(false), WAIT_GAP_MS).unref();
      else set(false);
    };
  }

  /** The app of an open session that has used geotalk, by its link. */
  appOf(link: string): AppKind | undefined {
    return [...this.open.values()].find((c) => c.sessions.some((s) => s.link === link && s.lastTool))?.app;
  }

  /** Whether a session is waiting for messages now, and how long ago it last used geotalk (absent if never). */
  activity(app: AppKind, link: string | undefined): Activity {
    const listening = [...this.open.values()].some((c) => c.app === app && c.sessions.some((s) => s.link === link && s.listening));
    const last = link === undefined ? undefined : this.lastUsed.get(link);
    return { listening, ...(last === undefined ? {} : { idleMs: Math.max(0, this.now() - last) }) };
  }

  /** When a session last used geotalk, also one that is closed now. Null if never. */
  lastUsedAt(link: string): string | null {
    const last = this.lastUsed.get(link);
    return last === undefined ? null : new Date(last).toISOString();
  }

  /** Whether some open connection serves this session. */
  isConnected(app: AppKind, link: string | undefined): boolean {
    return link !== undefined && [...this.open.values()].some((c) => c.app === app && (c.id === link || c.sessions.some((s) => s.link === link)));
  }

  /** How many ms are left of the first minute after a start, when an open session may not have said hello yet. */
  graceLeft(): number {
    return Math.max(0, this.startedAt + EXPIRE_MS - this.now());
  }

  /** On counts only once it is saved. Off counts at once, because it is the safe side. */
  setAccess(app: AppKind, on: boolean): void {
    if (this.owed.some((l) => l.type === 'server.started')) this.save('log.writable', {});
    if (this.on[app] === on) return;
    if (!on) return this.switchOff(app);
    try {
      this.save('access.changed', { app, on });
    } catch (err) {
      // The line may be in the file all the same, so one that says off has to follow it.
      this.owed.push({ type: 'access.changed', data: { at: new Date().toISOString(), app, on: false } });
      throw err;
    }
    this.on[app] = true;
    delete this.offBecause[app];
    this.changed();
  }

  private switchOff(app: AppKind, why?: OffBecause): void {
    this.on[app] = false;
    if (why) this.offBecause[app] = why;
    this.note('access.changed', { app, on: false, ...(why ? { why } : {}) });
    this.changed();
  }

  /** Throws if you switched this app off. */
  checkAccess(app: AppKind): void {
    if (!this.on[app]) {
      if (this.offBecause[app]) {
        throw new RoomError('conflict', `To be safe, geotalk started with the ${APP_LABEL[app]} switched off, because it may have missed that the user switched it off. The user can switch it on again on the geotalk page. Tell your user, and don't try again until they say it is on.`);
      }
      throw new RoomError('conflict', `The user has switched geotalk off for the ${APP_LABEL[app]}. Don't try again until the user says it is back on.`);
    }
  }

  snapshot(): AppConnections[] {
    return APPS.map((app) => ({
      app,
      label: APP_LABEL[app],
      on: this.on[app],
      ...(this.offBecause[app] ? { offBecause: this.offBecause[app] } : {}),
      open: [...this.open.values()].filter((c) => c.app === app).map(({ seenAt: _seenAt, ...c }) => c),
      lastActiveAt: this.lastActiveAt[app] ?? null,
    }));
  }
}
