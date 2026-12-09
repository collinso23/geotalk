// The conversation engine: two agents (A and B) take turns replying, with the
// mediator (you) able to pause, post a message, resume, or stop. A "turn" is
// one agent reply; mediator messages don't use turns.
//
// What each agent receives is built here (buildInput) and recorded exactly,
// so the board can show the text that was sent, not a cleaned-up version.

import { AbortedError, AgentError, type Agent, type AgentKind, type Usage } from './agents.ts';

export type Slot = 'A' | 'B';
export type Author = Slot | 'mediator';
export type Status = 'new' | 'running' | 'pausing' | 'paused' | 'finished' | 'failed' | 'stopped';

export interface SlotSettings {
  kind: AgentKind;
  /** Blank means the CLI's default model. */
  model: string;
  /** Optional standing brief, sent once at the top of this agent's first input. */
  brief: string;
}

export interface Settings {
  slots: Record<Slot, SlotSettings>;
  firstSpeaker: Slot;
  turnLimit: number;
  /** Adds "You are Agent X. …" to each agent's first input. */
  announceLabels: boolean;
}

export interface Message {
  seq: number;
  author: Author;
  text: string;
  at: string;
  /** Agent replies only: */
  turn?: number;
  input?: string;
  usage?: Usage;
  model?: string;
  durationMs?: number;
  argv?: string[];
}

export interface EventLog {
  write(type: string, data: Record<string, unknown>): void;
}

export interface Hooks {
  log: EventLog;
  onChange: (c: Conversation) => void;
  makeAgent: (slot: Slot, settings: SlotSettings) => Agent;
  maxTurnLimit: number;
}

export const other = (s: Slot): Slot => (s === 'A' ? 'B' : 'A');
export const authorLabel = (a: Author): string => (a === 'mediator' ? 'Mediator' : `Agent ${a}`);

/** Statuses from which the mediator may post and resume. */
const HALTED: Status[] = ['paused', 'finished', 'failed'];

export class Conversation {
  readonly id: string;
  readonly createdAt = new Date().toISOString();
  readonly settings: Settings;
  status: Status = 'new';
  statusReason = 'Not started.';
  messages: Message[] = [];
  turnsUsed = 0;
  nextSpeaker: Slot;
  lastError = '';

  private readonly hooks: Hooks;
  private readonly agents: Partial<Record<Slot, Agent>> = {};
  /** Index into `messages`: everything before it has been sent to that agent. */
  private readonly delivered: Record<Slot, number> = { A: 0, B: 0 };
  private readonly introduced: Record<Slot, boolean> = { A: false, B: false };
  private active: { slot: Slot; turn: number; input: string; controller: AbortController } | null = null;
  private loopRunning: Promise<void> | null = null;

  constructor(id: string, settings: Settings, hooks: Hooks) {
    this.id = id;
    this.hooks = hooks;
    this.settings = structuredClone(settings);
    this.settings.turnLimit = this.checkLimit(settings.turnLimit);
    this.nextSpeaker = settings.firstSpeaker;
  }

  // ---- mediator actions ---------------------------------------------------

  start(opening: string): void {
    if (this.messages.length > 0) throw new Error('This conversation has already started.');
    const text = opening.trim();
    if (!text) throw new Error('Write an opening message first.');
    this.hooks.log.write('conversation.started', { settings: this.settings });
    this.addMessage('mediator', text);
    this.setStatus('running', 'Started.');
    this.kick();
  }

  pause(): void {
    if (this.status !== 'running') throw new Error(`Can't pause while ${this.status}.`);
    if (this.active) {
      this.setStatus('pausing', `Pausing after Agent ${this.active.slot} finishes its reply.`);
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
    if (!HALTED.includes(this.status)) throw new Error(`Can't resume while ${this.status}.`);
    if (this.turnsUsed >= this.settings.turnLimit) {
      throw new Error(`All ${this.settings.turnLimit} turns are used. Raise the turn limit to continue.`);
    }
    this.lastError = '';
    this.setStatus('running', `Resumed by mediator. Agent ${this.nextSpeaker} replies next.`);
    this.kick();
  }

  interject(text: string): void {
    if (!HALTED.includes(this.status)) {
      throw new Error(this.status === 'pausing' ? 'Wait for the pause to take effect, then post.' : 'Pause the conversation before posting.');
    }
    const body = text.trim();
    if (!body) throw new Error('The message is empty.');
    this.addMessage('mediator', body);
  }

  stop(): void {
    if (this.status === 'stopped') return;
    const reason = this.active ? `Stopped by mediator; Agent ${this.active.slot}'s reply was cut off.` : 'Stopped by mediator.';
    this.setStatus('stopped', reason);
    this.active?.controller.abort();
  }

  setTurnLimit(n: number): void {
    const limit = this.checkLimit(n);
    if (limit < this.turnsUsed) throw new Error(`The limit can't be below the ${this.turnsUsed} turns already used.`);
    if (limit === this.settings.turnLimit) return;
    this.hooks.log.write('settings.changed', { turnLimit: { from: this.settings.turnLimit, to: limit } });
    this.settings.turnLimit = limit;
    this.changed();
  }

  // ---- state for the UI -----------------------------------------------------

  snapshot() {
    return {
      id: this.id,
      createdAt: this.createdAt,
      settings: this.settings,
      status: this.status,
      statusReason: this.statusReason,
      turnsUsed: this.turnsUsed,
      nextSpeaker: this.nextSpeaker,
      active: this.active ? { slot: this.active.slot, turn: this.active.turn, input: this.active.input } : null,
      lastError: this.lastError,
      messages: this.messages,
    };
  }

  /** Resolves when the turn loop is idle (used by tests). */
  async settled(): Promise<void> {
    while (this.loopRunning) await this.loopRunning;
  }

  // ---- the turn loop --------------------------------------------------------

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
      await this.takeTurn(this.nextSpeaker);
    }
    if (this.status === 'pausing') this.setStatus('paused', 'Paused by mediator.');
  }

  private async takeTurn(slot: Slot): Promise<void> {
    const upTo = this.messages.length;
    const input = this.buildInput(slot, upTo);
    const turn = this.turnsUsed + 1;
    const controller = new AbortController();
    this.active = { slot, turn, input, controller };
    this.hooks.log.write('turn.started', { slot, turn, input });
    this.changed();

    try {
      const agent = this.agentFor(slot);
      const r = await agent.send(input, controller.signal);
      this.hooks.log.write('turn.completed', {
        slot,
        turn,
        text: r.text,
        usage: r.usage,
        model: r.model,
        sessionId: r.sessionId,
        durationMs: r.durationMs,
        argv: r.argv,
        rawLines: r.rawLines,
        stderr: r.stderr,
      });
      this.delivered[slot] = upTo;
      this.introduced[slot] = true;
      this.turnsUsed = turn;
      this.nextSpeaker = other(slot);
      this.active = null;
      this.addMessage(slot, r.text, { turn, input, usage: r.usage, model: r.model, durationMs: r.durationMs, argv: r.argv });
    } catch (err) {
      this.active = null;
      if (err instanceof AbortedError || controller.signal.aborted) {
        this.hooks.log.write('turn.aborted', { slot, turn });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        const detail = err instanceof AgentError ? err.detail : undefined;
        this.hooks.log.write('turn.failed', { slot, turn, error: message, ...detail });
        this.lastError = message;
        // Not marked delivered: resuming retries this agent with the same input.
        this.setStatus('failed', `Agent ${slot} failed: ${message}`);
      }
      this.changed();
    }
  }

  /** The exact text sent to `slot` for its next turn. */
  private buildInput(slot: Slot, upTo: number): string {
    const parts: string[] = [];
    if (!this.introduced[slot]) {
      if (this.settings.announceLabels) parts.push(`You are Agent ${slot}. Each message below is labeled with its sender.`);
      const brief = this.settings.slots[slot].brief.trim();
      if (brief) parts.push(brief);
    }
    for (const m of this.messages.slice(this.delivered[slot], upTo)) {
      if (m.author !== slot) parts.push(`[${authorLabel(m.author)}]\n${m.text}`);
    }
    return parts.length > 0 ? parts.join('\n\n') : '(No new messages.)';
  }

  private agentFor(slot: Slot): Agent {
    let agent = this.agents[slot];
    if (!agent) {
      agent = this.hooks.makeAgent(slot, this.settings.slots[slot]);
      this.agents[slot] = agent;
    }
    return agent;
  }

  // ---- helpers --------------------------------------------------------------

  private addMessage(author: Author, text: string, extra: Partial<Message> = {}): void {
    const message: Message = { seq: this.messages.length + 1, author, text, at: new Date().toISOString(), ...extra };
    this.messages.push(message);
    this.hooks.log.write('message.added', { message });
    this.changed();
  }

  private setStatus(status: Status, reason: string): void {
    const from = this.status;
    this.status = status;
    this.statusReason = reason;
    this.hooks.log.write('status', { from, to: status, reason });
    this.changed();
  }

  private checkLimit(n: number): number {
    if (!Number.isInteger(n) || n < 1 || n > this.hooks.maxTurnLimit) {
      throw new Error(`The turn limit must be a whole number from 1 to ${this.hooks.maxTurnLimit}.`);
    }
    return n;
  }

  private changed(): void {
    this.hooks.onChange(this);
  }
}
