// Rebuilding rooms from their logs after a server restart (current format only;
// older formats open read-only, see archive.test.ts).

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Usage } from '../src/agents.ts';
import { BoardRoom, type Hooks } from '../src/board.ts';
import { JsonlLog, readLog } from '../src/log.ts';
import { YOU, type LoggedEvent } from '../src/room.ts';
import { CODE, FakeAgent, msgs, setup, until, type Recorded } from './helpers.ts';

/** Turns recorded events into log lines as they'd be read back from disk, then restores with fresh fake agents. */
function restoreFrom(recorded: Recorded[]) {
  const logged: LoggedEvent[] = JSON.parse(
    JSON.stringify(recorded.map((e, i) => ({ at: `2026-12-17T00:00:${String(i).padStart(2, '0')}.000Z`, type: e.type, ...e.data }))),
  );
  const agents: Record<string, FakeAgent> = {};
  const made: { id: string; sessionId?: string; usageTotals?: Usage }[] = [];
  const written: Recorded[] = [];
  const b = BoardRoom.restore('t1', logged, {
    log: { write: (type, data) => written.push({ type, data }) },
    onChange: () => {},
    newCode: () => CODE,
    makeAgent: (p, resume) => {
      made.push({ id: p.id, sessionId: resume?.sessionId, ...(resume?.usageTotals ? { usageTotals: resume.usageTotals } : {}) });
      return (agents[p.id] ??= new FakeAgent(`${p.id}2`));
    },
  });
  return { b, agents, made, written };
}

test('a finished room is rebuilt from its log without writing to it', async () => {
  const { b, events } = setup({ turnLimit: 2 });
  b.post(YOU, 'Opening');
  await b.settled();
  b.setTurnLimit(3);
  b.post(YOU, 'Follow-up question');

  const r = restoreFrom(events);
  assert.equal(r.b.restored, true);
  assert.equal(r.b.status, 'finished');
  assert.equal(r.b.turnsUsed, 2);
  assert.equal(r.b.pickNext(), 'A');
  assert.equal(r.b.settings.turnLimit, 3);
  assert.equal(r.b.room.createdAt, '2026-12-17T00:00:00.000Z');
  assert.equal(r.b.room.title, 'Opening');
  assert.deepEqual(r.b.room.entries, JSON.parse(JSON.stringify(b.room.entries)));
  assert.deepEqual(r.b.room.readUpTo, b.room.readUpTo);
  assert.equal(r.written.length, 0);
});

test('a rebuilt room resumes where it left off, in the same agent sessions', async () => {
  const { b, events } = setup({ turnLimit: 2 });
  b.post(YOU, 'Opening');
  await b.settled();
  b.post(YOU, 'Follow-up question');

  const r = restoreFrom(events);
  r.b.resume(4);
  await r.b.settled();
  assert.equal(r.b.status, 'finished');
  // Already introduced, so no label line; only what's new since each agent's last turn.
  assert.equal(r.agents.A.inputs[0], msgs('Agent B', 'B reply 1', 'Mediator', 'Follow-up question'));
  assert.equal(r.agents.B.inputs[0], msgs('Mediator', 'Follow-up question', 'Agent A', 'A2 reply 1'));
  assert.deepEqual(r.made, [
    { id: 'A', sessionId: 'A-session' },
    { id: 'B', sessionId: 'B-session' },
  ]);
  assert.equal(r.written[0].type, 'room.reopened');
  assert.equal(r.written.filter((e) => e.type === 'room.reopened').length, 1);
});

test('a room cut off mid-reply comes back paused and retries that reply', async () => {
  const { b, agents, events } = setup();
  agents.B.hold = true;
  b.post(YOU, 'Opening');
  await until(() => agents.B.waiting);
  const snapshot = [...events]; // the log as it stood when the server "died"

  const r = restoreFrom(snapshot);
  assert.equal(r.b.status, 'paused');
  assert.match(r.b.statusReason, /server stopped/);
  assert.equal(r.b.pickNext(), 'B');
  r.b.resume();
  await until(() => r.agents.B?.inputs.length === 1);
  r.b.stop();
  await r.b.settled();
  assert.equal(r.agents.B.inputs[0], agents.B.inputs[0]);
  assert.equal(r.made[0].sessionId, undefined, 'B never finished a turn, so it starts a new session');

  b.stop();
  await b.settled();
});

test('a failed room keeps its error when rebuilt', async () => {
  const { b, agents, events } = setup();
  agents.A.failOn = 1;
  b.post(YOU, 'Opening');
  await b.settled();
  const r = restoreFrom(events);
  assert.equal(r.b.status, 'failed');
  assert.match(r.b.lastError, /A broke/);

  b.resume();
  await b.settled();
  assert.equal(b.lastError, '');
  assert.equal(restoreFrom(events).b.lastError, '', 'an error cleared by resuming stays cleared after a rebuild');
});

/** Comparable state: what the page shows, minus timestamps the log records a moment apart and the revision, which is new each time. */
function state(b: BoardRoom) {
  const s = JSON.parse(JSON.stringify(b.snapshot()));
  delete s.restored;
  delete s.createdAt;
  delete s.revision;
  for (const p of s.participants) delete p.lastReadAt;
  return s;
}

test('rooms of every shape are rebuilt from their own log files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'geotalk-test-'));
  const shapes: Record<string, (b: BoardRoom) => Promise<void>> = {
    'no agents': async (b) => {
      b.join({ who: 'codex', via: 'app', id: 'codex', label: 'Codex app' });
      b.post(YOU, 'Plan');
      b.post('codex', 'private', 'private');
      b.readAs('codex');
    },
    'one agent': async (b) => {
      b.join({ kind: 'echo' });
      b.post(YOU, 'Hi');
      await b.settled();
    },
    'two agents and a guest': async (b) => {
      b.join({ kind: 'echo' });
      b.join({ kind: 'echo' });
      b.join({ who: 'claude', via: 'fake', label: 'Watcher' });
      b.post(YOU, 'Debate');
      await b.settled();
      b.readAs('watcher');
    },
    'an agent with tools: notes, a cut-off turn, and a shared part': async (b) => {
      b.join({ kind: 'claude' });
      b.post(YOU, 'Go');
      await b.settled();
      b.resume();
      await b.settled();
      b.share(2, 'My');
      await b.settled();
    },
    'three agents and a subagent': async (b) => {
      for (let i = 0; i < 3; i++) b.join({ kind: 'echo' });
      b.join({ kind: 'echo', parent: 'B', label: 'b' });
      b.post(YOU, 'Go');
      await b.settled();
    },
  };
  for (const [name, act] of Object.entries(shapes)) {
    const file = join(dir, `${name.replace(/\W+/g, '-')}.jsonl`);
    const hooks = (log: JsonlLog): Hooks => ({
      log,
      onChange: () => {},
      describeAgent: (_id, kind) => (kind === 'claude' ? { tools: ['post_message', 'read_messages'] } : {}),
      makeAgent: (p) => {
        const agent = new FakeAgent(p.id);
        if (p.agent?.tools) {
          agent.failOn = 1;
          agent.extra = { thinking: ['Hm.'], usage: { inputTokens: 5, cachedInputTokens: 0, outputTokens: 3, thinkingTokens: 1 } };
          agent.during = ({ key }) => void (b.toolCall(key) && b.postInTurn('My note', 'private'));
        }
        return agent;
      },
    });
    const b: BoardRoom = BoardRoom.create(name, { settings: { turnLimit: 6, announceLabels: true } }, hooks(new JsonlLog(file)));
    await act(b);
    if (name.startsWith('an agent with tools')) assert.deepEqual(b.room.entries.map((e) => e.cut ?? e.shares?.what ?? e.text), ['Go', 'My note', 'A broke', 'My note', 'A reply 2', "part of Agent A's note", 'My note', 'A reply 3']);
    const { events, skipped } = readLog(file);
    assert.equal(skipped, 0);
    const r = BoardRoom.restore(name, events, hooks(new JsonlLog(file)));
    assert.deepEqual(state(r), state(b), name);
    assert.equal(readLog(file).events.length, events.length, `${name}: rebuilding wrote nothing`);
  }
});

test('lines of an unknown type are ignored, and other formats are refused', async () => {
  const { b, events } = setup({ turnLimit: 1 });
  b.post(YOU, 'Opening');
  await b.settled();
  const r = restoreFrom([...events, { type: 'something.from.later', data: { x: 1 } }]);
  assert.equal(r.b.status, 'finished');

  const future = events.map((e, i) => (i === 0 ? { ...e, data: { ...e.data, format: 4 } } : e));
  assert.throws(() => restoreFrom(future), /this geotalk can go on with/);
  assert.throws(() => restoreFrom([{ type: 'conversation.created', data: { id: 'x' } }]), /this geotalk can go on with/);
});

test("a reply keeps the tool calls seen in the CLI's output, and a rebuilt room continues from each agent's running totals", async () => {
  const { b, agents, events } = setup({ turnLimit: 2 });
  const tools = { available: [], calls: [{ name: 'list_mcp_resources', input: '{}', output: '{"resources":[]}' }] };
  agents.A.extra = { tools, usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 1 }, usageTotals: { inputTokens: 50, cachedInputTokens: 40, outputTokens: 5 } };
  // B stands for a line logged before usageTotals existed: Codex's usage was then its running total.
  agents.B.extra = { usage: { inputTokens: 70, cachedInputTokens: 60, outputTokens: 7 } };
  b.post(YOU, 'Opening');
  await b.settled();

  const replyA = b.room.entries.find((e) => e.author === 'A');
  assert.deepEqual(replyA?.tools, tools);
  assert.equal(b.room.entries.find((e) => e.author === 'B')?.tools, undefined);
  assert.deepEqual(events.find((e) => e.type === 'turn.completed' && e.data.participant === 'A')?.data.usageTotals, { inputTokens: 50, cachedInputTokens: 40, outputTokens: 5 });

  const r = restoreFrom(events);
  assert.deepEqual(r.b.room.entries.find((e) => e.author === 'A')?.tools, tools);
  r.b.post(YOU, 'More');
  r.b.resume(4);
  await r.b.settled();
  assert.deepEqual(r.made, [
    { id: 'A', sessionId: 'A-session', usageTotals: { inputTokens: 50, cachedInputTokens: 40, outputTokens: 5 } },
    { id: 'B', sessionId: 'B-session', usageTotals: { inputTokens: 70, cachedInputTokens: 60, outputTokens: 7 } },
  ]);
});
