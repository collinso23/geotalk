import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AbortedError, AgentError, type Agent, type TurnResult } from '../src/agents.ts';
import { Conversation, type LoggedEvent, type Settings, type Slot } from '../src/board.ts';

/** A scripted agent: replies "<name> reply <n>", or waits until released when `hold` is set. */
class FakeAgent implements Agent {
  readonly kind = 'echo' as const;
  readonly name: string;
  inputs: string[] = [];
  hold = false;
  failOn = 0;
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
          resolve({ text: `${this.name} reply ${n}`, sessionId: `${this.name}-session`, argv: ['x'], rawLines: [], stderr: '', durationMs: 1 });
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

function setup(overrides: Partial<Settings> = {}) {
  const agents: Record<Slot, FakeAgent> = { A: new FakeAgent('A'), B: new FakeAgent('B') };
  const events: { type: string; data: Record<string, unknown> }[] = [];
  const settings: Settings = {
    slots: { A: { kind: 'echo', model: '', brief: '' }, B: { kind: 'echo', model: '', brief: '' } },
    firstSpeaker: 'A',
    turnLimit: 4,
    announceLabels: true,
    ...overrides,
  };
  const c = new Conversation('t1', settings, {
    log: { write: (type, data) => events.push({ type, data }) },
    onChange: () => {},
    makeAgent: (slot) => agents[slot],
    maxTurnLimit: 30,
  });
  return { c, agents, events };
}

const tick = () => new Promise((r) => setImmediate(r));
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  assert.ok(cond(), 'condition never became true');
}

test('agents alternate and the conversation finishes at the turn limit', async () => {
  const { c, agents } = setup();
  c.start('Debate: tabs or spaces?');
  await c.settled();
  assert.equal(c.status, 'finished');
  assert.equal(c.turnsUsed, 4);
  assert.deepEqual(c.messages.map((m) => m.author), ['mediator', 'A', 'B', 'A', 'B']);
  assert.equal(agents.A.inputs.length, 2);
  assert.equal(agents.B.inputs.length, 2);
});

test('each agent gets only what is new to it, with sender labels', async () => {
  const { c, agents } = setup();
  c.start('Opening topic');
  await c.settled();
  assert.equal(agents.A.inputs[0], 'You are Agent A. Each message below is labeled with its sender.\n\n[Mediator]\nOpening topic');
  assert.equal(
    agents.B.inputs[0],
    'You are Agent B. Each message below is labeled with its sender.\n\n[Mediator]\nOpening topic\n\n[Agent A]\nA reply 1',
  );
  assert.equal(agents.A.inputs[1], '[Agent B]\nB reply 1');
  assert.equal(agents.B.inputs[1], '[Agent A]\nA reply 2');
});

test('labels can be turned off and a brief is sent once, first', async () => {
  const { c, agents } = setup({
    announceLabels: false,
    turnLimit: 3,
    slots: { A: { kind: 'echo', model: '', brief: 'Argue for tabs.' }, B: { kind: 'echo', model: '', brief: '' } },
  });
  c.start('Go');
  await c.settled();
  assert.equal(agents.A.inputs[0], 'Argue for tabs.\n\n[Mediator]\nGo');
  assert.equal(agents.B.inputs[0], '[Mediator]\nGo\n\n[Agent A]\nA reply 1');
  assert.equal(agents.A.inputs[1], '[Agent B]\nB reply 1');
});

test('B can speak first', async () => {
  const { c } = setup({ firstSpeaker: 'B', turnLimit: 2 });
  c.start('Go');
  await c.settled();
  assert.deepEqual(c.messages.map((m) => m.author), ['mediator', 'B', 'A']);
});

test('pause waits for the current reply, then the mediator can post and the next agent answers', async () => {
  const { c, agents } = setup({ turnLimit: 6 });
  agents.A.hold = true;
  c.start('Opening');
  await until(() => agents.A.waiting);
  c.pause();
  assert.equal(c.status, 'pausing');
  assert.throws(() => c.interject('too early'), /Wait for the pause/);
  agents.A.finish();
  await c.settled();
  assert.equal(c.status, 'paused');
  assert.equal(c.turnsUsed, 1);
  assert.equal(c.nextSpeaker, 'B');

  c.interject('Mediator question: what about Go?');
  agents.B.hold = true;
  c.resume();
  await until(() => agents.B.waiting);
  c.pause();
  agents.B.finish();
  await c.settled();
  assert.equal(c.status, 'paused');
  assert.equal(
    agents.B.inputs[0],
    'You are Agent B. Each message below is labeled with its sender.\n\n[Mediator]\nOpening\n\n[Agent A]\nA reply 1\n\n[Mediator]\nMediator question: what about Go?',
  );
  assert.deepEqual(c.messages.map((m) => m.author), ['mediator', 'A', 'mediator', 'B']);
});

test('posting is refused while running', async () => {
  const { c, agents } = setup();
  agents.A.hold = true;
  c.start('Opening');
  await until(() => agents.A.waiting);
  assert.throws(() => c.interject('hi'), /Pause the conversation/);
  c.stop();
  await c.settled();
});

test('stop cuts off the reply in progress and ends the conversation', async () => {
  const { c, agents, events } = setup();
  agents.A.hold = true;
  c.start('Opening');
  await until(() => agents.A.waiting);
  c.stop();
  await c.settled();
  assert.equal(c.status, 'stopped');
  assert.equal(c.turnsUsed, 0);
  assert.ok(events.some((e) => e.type === 'turn.aborted'));
  assert.throws(() => c.resume(), /Can't resume while stopped/);
});

test('a failed turn can be retried with the same input', async () => {
  const { c, agents, events } = setup();
  agents.B.failOn = 1;
  c.start('Opening');
  await c.settled();
  assert.equal(c.status, 'failed');
  assert.match(c.lastError, /B broke/);
  assert.equal(c.nextSpeaker, 'B');
  const failed = events.find((e) => e.type === 'turn.failed');
  assert.equal(failed?.data.stderr, 'boom');

  c.resume();
  await c.settled();
  assert.equal(c.status, 'finished');
  assert.equal(agents.B.inputs[0], agents.B.inputs[1], 'retry resends the same input');
});

test('a finished conversation continues only after raising the limit', async () => {
  const { c } = setup({ turnLimit: 2 });
  c.start('Opening');
  await c.settled();
  assert.equal(c.status, 'finished');
  c.interject('One more round each, please.');
  assert.throws(() => c.resume(), /Raise the turn limit/);
  c.resume(4);
  await c.settled();
  assert.equal(c.status, 'finished');
  assert.equal(c.turnsUsed, 4);
  assert.deepEqual(c.messages.map((m) => m.author), ['mediator', 'A', 'B', 'mediator', 'A', 'B']);
});

test('turn limits are validated', () => {
  assert.throws(() => setup({ turnLimit: 0 }), /from 1 to 30/);
  assert.throws(() => setup({ turnLimit: 31 }), /from 1 to 30/);
  assert.throws(() => setup({ turnLimit: 2.5 }), /from 1 to 30/);
});

test('the log records the conversation in order', async () => {
  const { c, events } = setup({ turnLimit: 1 });
  c.start('Opening');
  await c.settled();
  assert.deepEqual(events.map((e) => e.type), [
    'conversation.started',
    'message.added',
    'status',
    'turn.started',
    'turn.completed',
    'message.added',
    'status',
  ]);
  const started = events.find((e) => e.type === 'turn.started');
  assert.match(String(started?.data.input), /\[Mediator\]\nOpening/);
});

// ---- restoring from a log ---------------------------------------------------

type Recorded = { type: string; data: Record<string, unknown> };

/** Turns recorded events into log lines as they'd be read back from disk, then restores. */
function restoreFrom(recorded: Recorded[]) {
  const logged: LoggedEvent[] = JSON.parse(
    JSON.stringify(recorded.map((e, i) => ({ type: e.type, at: `2026-12-09T00:00:${String(i).padStart(2, '0')}.000Z`, ...e.data }))),
  );
  const agents: Record<Slot, FakeAgent> = { A: new FakeAgent('A2'), B: new FakeAgent('B2') };
  const made: { slot: Slot; sessionId?: string }[] = [];
  const written: Recorded[] = [];
  const c = Conversation.restore('t1', logged, {
    log: { write: (type, data) => written.push({ type, data }) },
    onChange: () => {},
    makeAgent: (slot, _settings, sessionId) => {
      made.push({ slot, sessionId });
      return agents[slot];
    },
    maxTurnLimit: 30,
  });
  return { c, agents, made, written };
}

test('a finished conversation is rebuilt from its log without writing to it', async () => {
  const { c, events } = setup({ turnLimit: 2 });
  c.start('Opening');
  await c.settled();
  c.setTurnLimit(3);
  c.interject('Follow-up question');

  const r = restoreFrom(events);
  assert.equal(r.c.restored, true);
  assert.equal(r.c.status, 'finished');
  assert.equal(r.c.turnsUsed, 2);
  assert.equal(r.c.nextSpeaker, 'A');
  assert.equal(r.c.settings.turnLimit, 3);
  assert.equal(r.c.createdAt, '2026-12-09T00:00:00.000Z');
  assert.deepEqual(r.c.messages, JSON.parse(JSON.stringify(c.messages)));
  assert.equal(r.written.length, 0);
});

test('a restored conversation resumes where it left off, in the same agent sessions', async () => {
  const { c, events } = setup({ turnLimit: 2 });
  c.start('Opening');
  await c.settled();
  c.interject('Follow-up question');

  const r = restoreFrom(events);
  r.c.resume(4);
  await r.c.settled();
  assert.equal(r.c.status, 'finished');
  // Already introduced, so no label line; only what's new since each agent's last turn.
  assert.equal(r.agents.A.inputs[0], '[Agent B]\nB reply 1\n\n[Mediator]\nFollow-up question');
  assert.equal(r.agents.B.inputs[0], '[Mediator]\nFollow-up question\n\n[Agent A]\nA2 reply 1');
  assert.deepEqual(r.made, [
    { slot: 'A', sessionId: 'A-session' },
    { slot: 'B', sessionId: 'B-session' },
  ]);
  assert.equal(r.written.filter((e) => e.type === 'conversation.reopened').length, 1);
  assert.equal(r.written[0].type, 'conversation.reopened');
});

test('a conversation cut off mid-reply comes back paused and retries that reply', async () => {
  const { c, agents, events } = setup();
  agents.B.hold = true;
  c.start('Opening');
  await until(() => agents.B.waiting);
  const snapshot = [...events]; // the log as it stood when the server "died"

  const r = restoreFrom(snapshot);
  assert.equal(r.c.status, 'paused');
  assert.match(r.c.statusReason, /server stopped/);
  assert.equal(r.c.nextSpeaker, 'B');
  r.c.resume();
  await until(() => r.agents.B.inputs.length === 1);
  r.c.stop();
  await r.c.settled();
  assert.equal(r.agents.B.inputs[0], agents.B.inputs[0]);
  assert.equal(r.made[0].sessionId, undefined, 'B never finished a turn, so it starts a new session');

  c.stop();
  await c.settled();
});

test('a failed conversation keeps its error when restored', async () => {
  const { c, agents, events } = setup();
  agents.A.failOn = 1;
  c.start('Opening');
  await c.settled();
  const r = restoreFrom(events);
  assert.equal(r.c.status, 'failed');
  assert.match(r.c.lastError, /A broke/);
});

test('a log without a conversation.started event is refused', () => {
  assert.throws(() => restoreFrom([{ type: 'conversation.created', data: { id: 'x' } }]), /no conversation.started/);
});
