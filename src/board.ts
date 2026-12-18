// Turn-taking for a room. A room holds you and any number of participants;
// this runs the ones geotalk starts itself (agents A, B, C…, and subagents).
// The others (standalone apps, test fakes) post and read through the routes.
//
// Agents take turns in the order they joined. After each reply the next turn
// goes to the next agent in that order that has something new to read. When no
// agent has anything new, the room is "waiting", and any post wakes it.
//
// What each agent receives is built here (buildInput) and recorded exactly,
// so the page can show the text that was sent, not a cleaned-up version.

import { AbortedError, AgentError, type Agent, type AgentKind, type AgentResume, type Usage } from './agents.ts';
import {
  checkText,
  LOG_FORMAT,
  Room,
  RoomError,
  YOU,
  type AgentRecord,
  type Entry,
  type EventLog,
  type LoggedEvent,
  type Participant,
  type ReadEntry,
  type View,
  type Visibility,
  type Who,
} from './room.ts';

export type { EventLog, LoggedEvent } from './room.ts';

export type Status = 'waiting' | 'running' | 'pausing' | 'paused' | 'finished' | 'failed' | 'stopped';

export interface Settings {
  turnLimit: number;
  /** Adds "You are <label>. …" to each agent's first input. */
  announceLabels: boolean;
}

/** An agent for geotalk to run, as asked for when creating a room or adding one. */
export interface AgentSpec {
  kind: AgentKind;
  model?: string;
  brief?: string;
  id?: string;
  label?: string;
  parent?: string;
}

/** Someone who connects themselves (a standalone app, a test fake). */
export interface GuestSpec {
  who: Who;
  via: 'app' | 'fake';
  id?: string;
  label?: string;
  parent?: string;
  /** What reading gives it; conversation if not given. */
  view?: View;
}

export interface Hooks {
  log: EventLog;
  onChange: (r: BoardRoom) => void;
  /** `resume` is set when continuing an agent session recorded in the log. */
  makeAgent: (participant: Participant, resume?: AgentResume) => Agent;
  /** Where and how the agent runs (path, version, flags, work folder), recorded when it joins. */
  describeAgent?: (participantId: string, kind: AgentKind) => Partial<AgentRecord>;
}

/** Statuses from which you may resume. */
const HALTED: Status[] = ['paused', 'finished', 'failed'];
/** Statuses in which you may post. */
const YOU_MAY_POST: Status[] = ['waiting', ...HALTED];
const WAITING_REASON = 'Nothing new for any agent. A post continues the room.';

export class BoardRoom {
  readonly room: Room;
  readonly settings: Settings;
  status: Status = 'waiting';
  statusReason = '';
  turnsUsed = 0;
  /** The agent that replied last; the next turn starts looking after it. */
  lastSpeaker: string | null = null;
  lastError = '';

  private readonly hooks: Hooks;
  private readonly agents = new Map<string, Agent>();
  /** Each agent's CLI session (Claude session id / Codex thread id), for resuming. */
  private readonly sessionIds: Record<string, string> = {};
  /** What each agent's CLI reported after its last completed turn (Codex: running totals for its thread). */
  private readonly usageTotals: Record<string, Usage> = {};
  private readonly introduced = new Set<string>();
  private active: { participant: string; turn: number; input: string; controller: AbortController } | null = null;
  private loopRunning: Promise<void> | null = null;
  private reopenNoted = false;

  private constructor(room: Room, settings: Settings, hooks: Hooks) {
    this.room = room;
    this.settings = settings;
    this.hooks = hooks;
  }

  get id(): string {
    return this.room.id;
  }

  get restored(): boolean {
    return this.room.restored;
  }

  /** Creates a room with you in it, then the given agents in speaking order. Nothing runs until something is posted. */
  static create(
    id: string,
    options: { title?: string; settings: Settings; agents?: AgentSpec[]; notVisible?: string },
    hooks: Hooks,
  ): BoardRoom {
    const settings: Settings = {
      turnLimit: checkLimit(options.settings.turnLimit),
      announceLabels: options.settings.announceLabels !== false,
    };
    const title = (options.title ?? '').trim().slice(0, 100);
    hooks.log.write('room.created', {
      format: LOG_FORMAT,
      id,
      ...(title ? { title } : {}),
      settings,
      ...(options.notVisible ? { notVisible: options.notVisible } : {}),
    });
    const b = new BoardRoom(new Room(id, hooks.log, { title }), settings, hooks);
    b.room.join({ id: YOU, who: 'you', via: 'page', label: 'Mediator' });
    for (const spec of options.agents ?? []) b.addAgent(spec);
    b.statusReason = b.waitingReason();
    return b;
  }

  private waitingReason(): string {
    if (this.agentIds().length === 0) return 'No agents run here. Participants post and read through the routes.';
    return this.room.entries.length === 0 ? 'Waiting for a first post.' : WAITING_REASON;
  }

  /**
   * Rebuilds a room from its log (current format only), so it can be read and
   * continued after a server restart. Nothing is written until someone acts on it.
   */
  static restore(id: string, events: LoggedEvent[], hooks: Hooks): BoardRoom {
    const created = events[0];
    if (created?.type !== 'room.created' || created.format !== LOG_FORMAT) {
      throw new Error(`Not a format-${LOG_FORMAT} room log.`);
    }
    const settings: Settings = {
      turnLimit: Number(created.settings?.turnLimit ?? 10),
      announceLabels: created.settings?.announceLabels !== false,
    };
    const b = new BoardRoom(new Room(id, hooks.log), settings, hooks);
    for (const e of events) {
      if (b.room.apply(e)) continue;
      switch (e.type) {
        case 'turn.completed': {
          const who = String(e.participant);
          b.introduced.add(who);
          b.turnsUsed = Number(e.turn);
          b.lastSpeaker = who;
          if (typeof e.sessionId === 'string' && e.sessionId) b.sessionIds[who] = e.sessionId;
          // Lines written before usageTotals was logged have only usage, which for
          // Codex was its running total; Claude Code doesn't use this.
          const totals = e.usageTotals ?? e.usage;
          if (totals && typeof totals === 'object') b.usageTotals[who] = totals as Usage;
          break;
        }
        case 'turn.failed':
          b.lastError = String(e.error ?? '');
          break;
        case 'settings.changed':
          if (typeof e.turnLimit?.to === 'number') b.settings.turnLimit = e.turnLimit.to;
          break;
        case 'status':
          b.status = e.to as Status;
          b.statusReason = String(e.reason ?? '');
          // Resuming clears the last error; the "running" line it writes is the record of that.
          if (e.to === 'running') b.lastError = '';
          break;
      }
    }
    if (b.status === 'running' || b.status === 'pausing') {
      b.status = 'paused';
      b.statusReason = 'The server stopped during this room; a reply in progress, if any, was lost. Resume to continue.';
    } else if (!b.statusReason) {
      b.statusReason = b.waitingReason();
    }
    b.room.restored = true;
    return b;
  }

  // ---- participants ---------------------------------------------------------

  /** The agents geotalk runs here, in speaking order. */
  agentIds(): string[] {
    return this.room.participants.filter((p) => p.agent).map((p) => p.id);
  }

  /** Adds an agent for geotalk to run. It joins the end of the turn order and gets the history on its first turn. */
  join(spec: AgentSpec | GuestSpec): Participant {
    if (this.status === 'stopped') throw new RoomError('conflict', 'This room is stopped.');
    this.noteReopen();
    let p: Participant;
    if ('kind' in spec) {
      p = this.addAgent(spec);
    } else {
      if (spec.via !== 'app' && spec.via !== 'fake') throw new RoomError('invalid', '"via" must be "app" or "fake" for a participant that connects itself.');
      if (spec.who === 'you') throw new RoomError('invalid', 'You are already in every room.');
      p = this.room.join({ id: spec.id, label: spec.label, who: spec.who, via: spec.via, parent: spec.parent, view: spec.view });
    }
    this.changed();
    if (p.agent) this.wake(`${p.label} joined.`);
    return p;
  }

  private addAgent(spec: AgentSpec): Participant {
    const kinds: AgentKind[] = ['claude', 'codex', 'echo'];
    if (!kinds.includes(spec.kind)) throw new RoomError('invalid', `Choose an agent: ${kinds.join(', ')}.`);
    const parent = spec.parent ? this.room.require(spec.parent) : undefined;
    const id = this.room.resolveId({ id: spec.id, label: spec.label, parent: parent?.id, agent: { kind: spec.kind, model: '', brief: '' } });
    const agent: AgentRecord = {
      kind: spec.kind,
      model: spec.model ?? '',
      brief: spec.brief ?? '',
      ...this.hooks.describeAgent?.(id, spec.kind),
    };
    return this.room.join({ id, label: spec.label, who: spec.kind, via: spec.kind === 'echo' ? 'fake' : 'geotalk', parent: parent?.id, agent });
  }

  // ---- posting and reading ----------------------------------------------------

  /**
   * Posts as a participant. You post while the room is waiting, paused,
   * finished or failed (pause to step in). Others post any time until the room
   * is stopped. Geotalk posts for the agents it runs.
   */
  post(author: string, text: unknown, visibility: Visibility = 'room'): Entry {
    const p = this.room.require(author);
    if (p.agent) throw new RoomError('conflict', `${p.label} is run by geotalk, which posts its replies at its turns.`);
    if (this.status === 'stopped') throw new RoomError('conflict', 'This room is stopped.');
    if (author === YOU && !YOU_MAY_POST.includes(this.status)) {
      throw new RoomError('conflict', this.status === 'pausing' ? 'Wait for the pause to take effect, then post.' : 'Pause the room before posting.');
    }
    const body = checkText(text);
    this.noteReopen();
    const entry = this.room.post(author, body, { visibility, observed: 'post' });
    this.changed();
    if (entry.visibility === 'room') this.wake(`New post from ${p.label}.`);
    return entry;
  }

  /** What's new to `reader`, for participants that read through the routes. Moves its marker and logs the read. */
  /** A read through the route: what's new to `reader`, in its view (see Room.asRead). */
  readAs(reader: string): { entries: ReadEntry[]; from: number; to: number } {
    const p = this.room.require(reader);
    if (p.agent) throw new RoomError('conflict', `${p.label} is run by geotalk, which reads for it at its turns.`);
    this.noteReopen();
    const from = this.room.readUpTo[reader] ?? 0;
    const entries = this.room.read(reader, { by: 'route' }).map((e) => this.room.asRead(reader, e));
    this.changed();
    return { entries, from, to: this.room.readUpTo[reader] };
  }

  // ---- your controls --------------------------------------------------------

  pause(): void {
    if (this.status !== 'running') throw new RoomError('conflict', `Can't pause while ${this.status}.`);
    if (this.active) {
      this.setStatus('pausing', `Pausing after ${this.room.labelOf(this.active.participant)} finishes its reply.`);
    } else {
      this.setStatus('paused', 'Paused by mediator.');
    }
  }

  resume(turnLimit?: number): void {
    if (turnLimit !== undefined) this.setTurnLimit(turnLimit);
    if (this.status === 'pausing') {
      this.setStatus('running', 'Pause cancelled.');
      return;
    }
    if (!HALTED.includes(this.status)) throw new RoomError('conflict', `Can't resume while ${this.status}.`);
    if (this.turnsUsed >= this.settings.turnLimit) {
      throw new RoomError('conflict', `All ${this.settings.turnLimit} turns are used. Raise the turn limit to continue.`);
    }
    this.noteReopen();
    this.lastError = '';
    const next = this.pickNext();
    if (!next) {
      this.setStatus('waiting', WAITING_REASON);
      return;
    }
    this.setStatus('running', `Resumed by mediator. ${this.room.labelOf(next)} replies next.`);
    this.kick();
  }

  stop(): void {
    if (this.status === 'stopped') return;
    this.noteReopen();
    const reason = this.active ? `Stopped by mediator; ${this.room.labelOf(this.active.participant)}'s reply was cut off.` : 'Stopped by mediator.';
    this.setStatus('stopped', reason);
    this.active?.controller.abort();
  }

  /** `note` is added to the log line, e.g. how many more turns you asked for. */
  setTurnLimit(n: number, note: Record<string, unknown> = {}): void {
    const limit = checkLimit(n);
    if (limit < this.turnsUsed) throw new RoomError('invalid', `The limit can't be below the ${this.turnsUsed} turns already used.`);
    if (limit === this.settings.turnLimit) return;
    this.noteReopen();
    this.hooks.log.write('settings.changed', { turnLimit: { from: this.settings.turnLimit, to: limit }, ...note });
    this.settings.turnLimit = limit;
    this.changed();
  }

  /**
   * Lets the agents take `n` more turns from here: the limit becomes the turns
   * used so far plus `n`, counted after a reply in progress if there is one.
   * A paused, finished or failed room then resumes (a pausing one carries on).
   * A waiting room starts when someone posts.
   */
  runMore(n: number): void {
    if (this.status === 'stopped') throw new RoomError('conflict', 'This room is stopped.');
    if (!Number.isSafeInteger(n) || n < 1) throw new RoomError('invalid', 'The number of turns must be a whole number, 1 or more.');
    const from = this.turnsUsed + (this.active ? 1 : 0);
    this.setTurnLimit(from + n, { more: n });
    if (HALTED.includes(this.status) || this.status === 'pausing') this.resume();
  }

  // ---- state for the page -----------------------------------------------------

  snapshot() {
    const next = this.status === 'stopped' ? null : this.pickNext();
    return {
      id: this.id,
      readOnly: false as const,
      format: LOG_FORMAT,
      title: this.room.title || 'Untitled room',
      createdAt: this.room.createdAt,
      restored: this.restored,
      settings: this.settings,
      status: this.status,
      statusReason: this.statusReason,
      turnsUsed: this.turnsUsed,
      next: next ? { participant: next, label: this.room.labelOf(next) } : null,
      active: this.active ? { participant: this.active.participant, turn: this.active.turn, input: this.active.input } : null,
      lastError: this.lastError,
      participants: this.room.participants.map((p) => ({
        ...p,
        readUpTo: this.room.readUpTo[p.id] ?? 0,
        lastReadAt: this.room.lastReadAt[p.id] ?? null,
      })),
      entries: this.room.entries,
    };
  }

  summary() {
    const last = this.room.entries.at(-1);
    return {
      id: this.id,
      readOnly: false as const,
      format: LOG_FORMAT,
      title: this.room.title || 'Untitled room',
      createdAt: this.room.createdAt,
      restored: this.restored,
      participantCount: this.room.participants.length,
      agentCount: this.agentIds().length,
      entryCount: this.room.entries.length,
      lastAt: last?.at ?? null,
      status: this.status,
      turnsUsed: this.turnsUsed,
      turnLimit: this.settings.turnLimit,
    };
  }

  /** Resolves when the turn loop is idle (used by tests). */
  async settled(): Promise<void> {
    while (this.loopRunning) await this.loopRunning;
  }

  // ---- the turn loop --------------------------------------------------------

  /** The next agent in speaking order, after the last one to reply, that has something new to read. */
  pickNext(): string | null {
    const order = this.agentIds();
    const start = this.lastSpeaker ? order.indexOf(this.lastSpeaker) + 1 : 0;
    for (let i = 0; i < order.length; i++) {
      const id = order[(start + i) % order.length];
      if (this.room.unread(id).length > 0) return id;
    }
    return null;
  }

  /** A waiting room starts again when some agent has something new. */
  private wake(reason: string): void {
    if (this.status !== 'waiting' || !this.pickNext()) return;
    if (this.turnsUsed >= this.settings.turnLimit) {
      this.setStatus('finished', `Turn limit reached (${this.turnsUsed} of ${this.settings.turnLimit}). Raise the limit and resume to continue.`);
      return;
    }
    this.setStatus('running', reason);
    this.kick();
  }

  private kick(): void {
    if (this.loopRunning) return;
    this.loopRunning = this.loop().finally(() => {
      this.loopRunning = null;
    });
  }

  private async loop(): Promise<void> {
    while (this.status === 'running') {
      if (this.turnsUsed >= this.settings.turnLimit) {
        this.setStatus('finished', `Turn limit reached (${this.turnsUsed} of ${this.settings.turnLimit}).`);
        break;
      }
      const next = this.pickNext();
      if (!next) {
        this.setStatus('waiting', WAITING_REASON);
        break;
      }
      await this.takeTurn(next);
    }
    if (this.status === 'pausing') this.setStatus('paused', 'Paused by mediator.');
  }

  private async takeTurn(id: string): Promise<void> {
    const p = this.room.require(id);
    const upTo = this.room.entries.length;
    const input = this.buildInput(id, upTo);
    const turn = this.turnsUsed + 1;
    const controller = new AbortController();
    this.active = { participant: id, turn, input, controller };
    this.hooks.log.write('turn.started', { participant: id, turn, input });
    this.changed();

    try {
      const agent = this.agentFor(p);
      const r = await agent.send(input, controller.signal);
      this.hooks.log.write('turn.completed', {
        participant: id,
        turn,
        text: r.text,
        usage: r.usage,
        usageTotals: r.usageTotals,
        model: r.model,
        sessionId: r.sessionId,
        durationMs: r.durationMs,
        argv: r.argv,
        rawLines: r.rawLines,
        stderr: r.stderr,
      });
      this.introduced.add(id);
      if (r.sessionId) this.sessionIds[id] = r.sessionId;
      if (r.usageTotals) this.usageTotals[id] = r.usageTotals;
      this.turnsUsed = turn;
      this.lastSpeaker = id;
      this.active = null;
      // The agent has now read everything it was sent; then its reply goes in the room.
      this.room.read(id, { by: 'turn', upTo, turn });
      this.room.post(id, r.text, {
        observed: p.agent?.kind === 'echo' ? 'reply' : 'stream',
        extra: { turn, input, usage: r.usage, tools: r.tools, model: r.model, durationMs: r.durationMs, argv: r.argv },
      });
      this.changed();
    } catch (err) {
      this.active = null;
      if (err instanceof AbortedError || controller.signal.aborted) {
        this.hooks.log.write('turn.aborted', { participant: id, turn });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        const detail = err instanceof AgentError ? err.detail : undefined;
        this.hooks.log.write('turn.failed', { participant: id, turn, error: message, ...detail });
        this.lastError = message;
        // The marker didn't move: resuming retries this agent with the same input.
        this.setStatus('failed', `${p.label} failed: ${message}`);
      }
      this.changed();
    }
  }

  /** The exact text sent to agent `id` for its next turn: everything new to it up to entry `upTo`, labeled by sender. */
  private buildInput(id: string, upTo: number): string {
    const p = this.room.require(id);
    const parts: string[] = [];
    if (!this.introduced.has(id)) {
      if (this.settings.announceLabels) parts.push(`You are ${p.label}. Each message below is labeled with its sender.`);
      const brief = (p.agent?.brief ?? '').trim();
      if (brief) parts.push(brief);
    }
    for (const e of this.room.unread(id, upTo)) parts.push(`[${this.room.labelOf(e.author)}]\n${e.text}`);
    return parts.length > 0 ? parts.join('\n\n') : '(No new messages.)';
  }

  private agentFor(p: Participant): Agent {
    let agent = this.agents.get(p.id);
    if (!agent) {
      const sessionId = this.sessionIds[p.id];
      agent = this.hooks.makeAgent(p, sessionId ? { sessionId, usageTotals: this.usageTotals[p.id] } : undefined);
      this.agents.set(p.id, agent);
    }
    return agent;
  }

  // ---- helpers --------------------------------------------------------------

  private setStatus(status: Status, reason: string): void {
    const from = this.status;
    this.status = status;
    this.statusReason = reason;
    this.hooks.log.write('status', { from, to: status, reason });
    this.changed();
  }

  /** The first change to a restored room is marked in its log. */
  private noteReopen(): void {
    if (!this.room.restored || this.reopenNoted) return;
    this.reopenNoted = true;
    this.hooks.log.write('room.reopened', { reason: 'Rebuilt from this log after a server restart.' });
  }

  private changed(): void {
    this.hooks.onChange(this);
  }
}

export type RoomSnapshot = ReturnType<BoardRoom['snapshot']>;
export type RoomSummary = ReturnType<BoardRoom['summary']>;

/** A room's turn limit: any whole number from 1 up. There is no maximum; you choose how far a room may run. */
function checkLimit(n: number): number {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new RoomError('invalid', 'The turn limit must be a whole number, 1 or more.');
  }
  return n;
}
