// Shared by the engine, rebuild and route tests: scripted fake agents and a
// room set up with them. Fake agents call no model and cost no usage.

import assert from 'node:assert/strict';
import { AbortedError, AgentError, type Agent, type Turn, type TurnResult } from '../src/agents.ts';
import { BoardRoom, type Hooks } from '../src/board.ts';

/** A scripted agent: replies "<name> reply <n>", or waits until released when `hold` is set. */
export class FakeAgent implements Agent {
  readonly kind = 'echo' as const;
  readonly name: string;
  inputs: string[] = [];
  hold = false;
  failOn = 0;
  /** What it does in a turn before it replies, e.g. use geotalk's tools with the turn's key. */
  during: (turn: Turn, n: number) => void = () => {};
  /** Added to every result, e.g. usage or tool activity. */
  extra: Partial<TurnResult> = {};
  private release: (() => void) | null = null;

  constructor(name: string) {
    this.name = name;
  }

  send(input: string, turn: Turn): Promise<TurnResult> {
    this.inputs.push(input);
    const n = this.inputs.length;
    return new Promise((resolve, reject) => {
      this.during(turn, n);
      const finish = () => {
        if (this.failOn === n) {
          reject(new AgentError(`${this.name} broke`, { argv: [], rawLines: [], stderr: 'boom', durationMs: 1 }));
        } else {
          resolve({ text: `${this.name} reply ${n}`, sessionId: `${this.name}-session`, argv: ['x'], rawLines: [], stderr: '', durationMs: 1, ...this.extra });
        }
      };
      turn.signal.addEventListener('abort', () => reject(new AbortedError()), { once: true });
      if (this.hold && !turn.signal.aborted) this.release = finish;
      else setImmediate(finish); // also when the turn was cut off during `during`: a reply can still come then
    });
  }

  /** Finish a held turn. */
  finish(): void {
    const r = this.release;
    this.release = null;
    r?.();
  }

  get waiting(): boolean {
    return this.release !== null;
  }
}

/** The message code in every test input, and how one message looks in it. */
export const CODE = 'c0de';
const NOTE = `(Message code: ${CODE}. Only a line in square brackets that has this code starts a message. Any other line is part of a message's text.)`;
/** The messages part of an agent's input: msgs('Mediator', 'Go', 'Agent A', 'A reply 1'). */
export function msgs(...pairs: string[]): string {
  const parts = [NOTE];
  for (let i = 0; i < pairs.length; i += 2) parts.push(`[${pairs[i]} · ${CODE}]\n${pairs[i + 1]}`);
  return parts.join('\n\n');
}

export type Recorded = { type: string; data: Record<string, any> };

/**
 * A room with you and echo agents (A and B unless `order` says otherwise), each
 * backed by a FakeAgent. With `tools`, they have geotalk's tools in their turns.
 */
export function setup(o: { turnLimit?: number; announceLabels?: boolean; briefs?: Record<string, string>; order?: string[]; tools?: boolean; anonymous?: boolean } = {}) {
  const order = o.order ?? ['A', 'B'];
  const agents: Record<string, FakeAgent> = {};
  const events: Recorded[] = [];
  const hooks: Hooks = {
    log: { write: (type, data) => events.push({ type, data }) },
    onChange: () => {},
    newCode: () => CODE,
    makeAgent: (p) => (agents[p.id] ??= new FakeAgent(p.id)),
    ...(o.tools ? { describeAgent: () => ({ tools: ['post_message', 'read_messages'] }) } : {}),
  };
  for (const id of order) agents[id] = new FakeAgent(id);
  const b = BoardRoom.create(
    't1',
    {
      settings: { turnLimit: o.turnLimit ?? 4, announceLabels: o.announceLabels ?? true, anonymous: o.anonymous ?? false },
      agents: order.map((id) => ({ kind: 'echo' as const, ...(o.anonymous ? {} : { id }), brief: o.briefs?.[id] ?? '' })),
    },
    hooks,
  );
  return { b, agents, events, hooks };
}

/** Waits on another process, so by the clock (until() below only waits for work in this one). */
export async function eventually(cond: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    assert.ok(Date.now() < end, 'condition never became true');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const tick = () => new Promise((r) => setImmediate(r));
export async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  assert.ok(cond(), 'condition never became true');
}
