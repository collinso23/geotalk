// Shared by the engine, rebuild and route tests: scripted fake agents and a
// room set up with them. Fake agents call no model and cost no usage.

import assert from 'node:assert/strict';
import { AbortedError, AgentError, type Agent, type TurnResult } from '../src/agents.ts';
import { BoardRoom, type Hooks } from '../src/board.ts';

/** A scripted agent: replies "<name> reply <n>", or waits until released when `hold` is set. */
export class FakeAgent implements Agent {
  readonly kind = 'echo' as const;
  readonly name: string;
  inputs: string[] = [];
  hold = false;
  failOn = 0;
  /** Added to every result, e.g. usage or tool activity. */
  extra: Partial<TurnResult> = {};
  private release: (() => void) | null = null;

  constructor(name: string) {
    this.name = name;
  }

  send(input: string, signal: AbortSignal): Promise<TurnResult> {
    this.inputs.push(input);
    const n = this.inputs.length;
    return new Promise((resolve, reject) => {
      const finish = () => {
        if (this.failOn === n) {
          reject(new AgentError(`${this.name} broke`, { argv: [], rawLines: [], stderr: 'boom', durationMs: 1 }));
        } else {
          resolve({ text: `${this.name} reply ${n}`, sessionId: `${this.name}-session`, argv: ['x'], rawLines: [], stderr: '', durationMs: 1, ...this.extra });
        }
      };
      signal.addEventListener('abort', () => reject(new AbortedError()), { once: true });
      if (this.hold) this.release = finish;
      else setImmediate(finish);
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

/** A room with you and echo agents (A and B unless `order` says otherwise), each backed by a FakeAgent. */
export function setup(o: { turnLimit?: number; announceLabels?: boolean; briefs?: Record<string, string>; order?: string[] } = {}) {
  const order = o.order ?? ['A', 'B'];
  const agents: Record<string, FakeAgent> = {};
  const events: Recorded[] = [];
  const hooks: Hooks = {
    log: { write: (type, data) => events.push({ type, data }) },
    onChange: () => {},
    newCode: () => CODE,
    makeAgent: (p) => (agents[p.id] ??= new FakeAgent(p.id)),
  };
  for (const id of order) agents[id] = new FakeAgent(id);
  const b = BoardRoom.create(
    't1',
    {
      settings: { turnLimit: o.turnLimit ?? 4, announceLabels: o.announceLabels ?? true },
      agents: order.map((id) => ({ kind: 'echo' as const, id, brief: o.briefs?.[id] ?? '' })),
    },
    hooks,
  );
  return { b, agents, events, hooks };
}

const tick = () => new Promise((r) => setImmediate(r));
export async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  assert.ok(cond(), 'condition never became true');
}
