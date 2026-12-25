// What happens when a log can't be written: nothing counts that isn't saved, and
// nothing that was saved is lost. The disk is a function here that fails on demand.

import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Turn } from '../src/agents.ts';
import { BoardRoom, CHANGES_NOTICE, type Hooks } from '../src/board.ts';
import { JsonlLog, readLog } from '../src/log.ts';
import { RoomNumbers } from '../src/numbers.ts';
import { BLOCKED_NOTE, canGoOn, formatOf, SaveError, YOU, type LoggedEvent } from '../src/room.ts';
import { startBoard } from './board-server.ts';
import { CODE, FakeAgent, until } from './helpers.ts';

const folder = () => mkdtempSync(join(tmpdir(), 'geotalk-save-'));
const types = (file: string) => readLog(file).events.map((e) => e.type);
/** A disk that is full for files whose name has `full` in it. `part` bytes of a line still get written; -1 is all but its line break. */
function disk() {
  const d = {
    full: '',
    fullToo: [] as string[],
    part: 0,
    append(file: string, text: string) {
      if ((d.full && file.includes(d.full)) || d.fullToo.some((name) => file.includes(name))) {
        if (d.part !== 0) appendFileSync(file, Buffer.from(text, 'utf8').subarray(0, d.part));
        throw new Error(`ENOSPC: no space left on device, write '${file}'`);
      }
      appendFileSync(file, text, 'utf8');
    },
  };
  return d;
}

// ---- one log -------------------------------------------------------------------

test('a last line that was cut off keeps its bytes, and the next line is not lost with it', () => {
  const euro = Buffer.from('{"type":"b","text":"€', 'utf8');
  const long = Buffer.from(`{"type":"b","text":"${'x'.repeat(200_000)}`, 'utf8');
  for (const cut of [Buffer.from('{"type":"b","te'), euro, euro.subarray(0, -1), long, Buffer.from('{"n":1}'), Buffer.from('7')]) {
    const file = join(folder(), 'r.jsonl');
    const before = Buffer.concat([Buffer.from('{"type":"a"}\n'), cut]);
    writeFileSync(file, before);
    const log = new JsonlLog(file);
    log.write('c', {});
    log.write('d', {});
    assert.deepEqual(readFileSync(file).subarray(0, before.length), before, 'what was there is unchanged');
    const { events, skipped } = readLog(file);
    assert.deepEqual([events.map((e) => e.type), skipped], [['a', 'log.recovered', 'c', 'd'], 1]);
    assert.equal(events[1].cutOffBytes, cut.length);
  }
});

test('a whole last line that only lacks its line break is not called damaged', () => {
  const file = join(folder(), 'r.jsonl');
  writeFileSync(file, '{"type":"a"}\n{"type":"b"}');
  new JsonlLog(file).write('c', {});
  assert.equal(readFileSync(file, 'utf8').split('\n').slice(0, 2).join('|'), '{"type":"a"}|{"type":"b"}');
  assert.deepEqual([types(file), readLog(file).skipped], [['a', 'b', 'c'], 0]);
});

test('after a failed write, the log mends its end before the next line, also when mending fails at first', () => {
  const file = join(folder(), 'new', 'r.jsonl');
  const d = disk();
  const log = new JsonlLog(file, d.append);
  log.write('a', {});
  Object.assign(d, { full: 'r.jsonl', part: 9 });
  assert.throws(() => log.write('b', {}), (err: any) => err instanceof SaveError && /ENOSPC/.test(err.detail) && !/ENOSPC/.test(err.message));
  assert.throws(() => log.write('b', {}), SaveError, 'this one fails while mending');
  d.full = '';
  log.write('c', {});
  assert.deepEqual(types(file).filter((t) => t !== 'log.recovered'), ['a', 'c']);
  assert.ok(readFileSync(file, 'utf8').endsWith('}\n'));
});

test('a room number counts only once it is saved', () => {
  const file = join(folder(), 'rooms.jsonl');
  const d = disk();
  const numbers = new RoomNumbers(file, d.append);
  d.full = 'rooms';
  assert.throws(() => numbers.of('x'), SaveError);
  d.full = '';
  assert.deepEqual([numbers.of('y'), numbers.of('x'), numbers.of('y')], [1, 2, 1]);
  assert.deepEqual([new RoomNumbers(file).of('x'), types(file)[0]], [2, 'rooms.created']);
});

test('a number that got into the file although its write failed is not given again', () => {
  const file = join(folder(), 'rooms.jsonl');
  const d = disk();
  const numbers = new RoomNumbers(file, d.append);
  numbers.of('first');
  Object.assign(d, { full: 'rooms', part: -1 });
  assert.throws(() => numbers.of('x'), SaveError);
  assert.throws(() => numbers.of('y'), SaveError);
  d.full = '';
  const given = ['y', 'x', 'z', 'first'].map((r) => numbers.of(r));
  assert.equal(new Set(given).size, 4);
  const again = new RoomNumbers(file);
  assert.deepEqual(['y', 'x', 'z', 'first'].map((r) => again.of(r)), given);
  const logged = readLog(file).events.filter((e) => e.type === 'room.numbered').map((e) => e.number);
  assert.equal(new Set(logged).size, logged.length, 'each number is in the log once');
});

// ---- formats ---------------------------------------------------------------------

test('geotalk goes on with formats 2 to 4, unless a later line needs more', () => {
  const log = (format: unknown, ...more: object[]): LoggedEvent[] => [{ type: 'room.created', format, id: 'r', settings: {} } as LoggedEvent, ...(more as LoggedEvent[])];
  assert.deepEqual([1, 2, 3, 4, 5, undefined, '4'].map((f) => canGoOn(log(f))), [false, true, true, true, false, false, false]);
  assert.equal(canGoOn(log(2, { type: 'room.needs', format: 4 })), true);
  assert.deepEqual([formatOf(log(2, { type: 'room.needs', format: 5 })), canGoOn(log(2, { type: 'room.needs', format: 5 }))], [5, false]);
  assert.equal(canGoOn(log(4, { type: 'room.needs' })), false, 'one it cannot read is not a yes');
  assert.equal(canGoOn([]), false);
});

test('a room that needs a newer geotalk is only shown, and its log is not touched', async () => {
  const runs = folder();
  const file = join(runs, '2026-12-25_000000_abcd.jsonl');
  const lines = [{ type: 'room.created', format: 2, id: 'r', title: 'Later', settings: { approveChanges: true } }, { type: 'entry.posted', entry: { seq: 1, author: 'you', text: 'Hi' } }, { type: 'room.needs', format: 5 }];
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const before = readFileSync(file);
  const s = await startBoard(runs);
  try {
    const [room] = (await s.call('GET', '/api/rooms')).body;
    assert.deepEqual([room.readOnly, room.format, room.newer, room.title], [true, 5, true, 'Later']);
    const post = await s.call('POST', `/api/rooms/${room.id}/post`, { as: 'you', text: 'Hi' });
    assert.deepEqual([post.status, post.body.error], [409, 'This room needs a newer geotalk, so it is shown read-only.']);
  } finally {
    await s.close();
  }
  assert.deepEqual(readFileSync(file), before);
});

/** A log that is only in memory. */
const inMemory = (lines: LoggedEvent[]) => ({ write: (type: string, data: object) => void lines.push(JSON.parse(JSON.stringify({ type, at: '2026-12-25T00:00:00.000Z', ...data }))) });

/** The log of a room with one agent, as an older geotalk made it. */
function olderRoom(format: number): LoggedEvent[] {
  const lines: LoggedEvent[] = [];
  BoardRoom.create('r', { settings: { turnLimit: 9, announceLabels: true }, agents: [{ kind: 'echo' }] }, { log: inMemory(lines), onChange: () => {}, makeAgent: () => new FakeAgent('A') });
  lines[0].format = format;
  return lines;
}

test('an older room keeps older geotalks out before the first line that they would misread', async () => {
  const kinds: Record<string, (b: BoardRoom, agent: FakeAgent) => unknown> = {
    'thinking, which they would show to others': (b, agent) => {
      agent.extra = { thinking: ['a thought'] };
      b.post(YOU, 'Go');
    },
    'a shared note, which they would take for your own words': (b) => b.share(b.room.post('A', 'My note', { visibility: 'private', observed: 'stream' }).seq, 'My note'),
    'an agent that posts by itself, which they would run as one that does not': (b) => b.join({ kind: 'echo' }),
  };
  for (const format of [2, 3]) {
    for (const [name, step] of Object.entries(kinds)) {
      const lines = olderRoom(format);
      const agent = new FakeAgent('A');
      const hooks: Hooks = { log: inMemory(lines), onChange: () => {}, makeAgent: () => agent, describeAgent: () => ({ tools: ['post_message'] }) };
      const b = BoardRoom.restore('r', structuredClone(lines), hooks);
      b.post(YOU, 'As before');
      await b.settled();
      b.rename('As before');
      assert.deepEqual([b.format, lines.some((e) => e.type === 'room.needs')], [format, false], 'what they can read keeps nobody out');

      await step(b, agent);
      await b.settled();
      const at = lines.findIndex((e) => e.type === 'room.needs');
      const { type, participant, entry } = lines[at + 1];
      assert.deepEqual([lines[at].format, type === 'participant.joined' ? 'an agent' : Object.keys(entry).find((k) => k === 'thinking' || k === 'shares')], [4, participant ? 'an agent' : name.startsWith('thinking') ? 'thinking' : 'shares'], name);
      assert.deepEqual([b.format, b.snapshot().format, formatOf(lines)], [4, 4, 4]);

      const again = BoardRoom.restore('r', structuredClone(lines), hooks);
      await step(again, agent);
      await again.settled();
      assert.equal(lines.filter((e) => e.type === 'room.needs').length, 1, 'once is enough, also after a restart');
    }
  }
});

test('a new room needs no such line: its first one says it', async () => {
  const lines: LoggedEvent[] = [];
  const agent = new FakeAgent('A');
  agent.extra = { thinking: ['a thought'] };
  const b = BoardRoom.create('r', { settings: { turnLimit: 9, announceLabels: true }, agents: [{ kind: 'echo' }] }, { log: inMemory(lines), onChange: () => {}, makeAgent: () => agent, describeAgent: () => ({ tools: ['post_message'] }) });
  b.post(YOU, 'Go');
  await b.settled();
  assert.deepEqual([lines[0].format, b.format, lines.filter((e) => e.type === 'room.needs')], [4, 4, []]);
});

// ---- a room -----------------------------------------------------------------------

/** What a room holds, and what it knows about its agents, without the times, which the log gives a moment apart. */
function held(b: BoardRoom) {
  const { room } = b;
  const { status, turnsUsed } = b.snapshot();
  const people = room.participants.map((p) => ({ ...p, removed: p.removed && { told: p.removed.told }, retired: p.retired?.by }));
  const agents = { sessions: b['sessionIds'], introduced: [...b['introduced']], unfinished: [...b['unfinished']], lastSpeaker: b.lastSpeaker };
  return JSON.parse(JSON.stringify({ format: b.format, title: room.title, status: ['running', 'pausing'].includes(status) ? 'paused' : status, turnsUsed, settings: b.settings, people, entries: room.entries, read: room.readUpTo, readers: Object.keys(room.lastReadAt).sort(), agents }));
}

type Step = (b: BoardRoom, agent: FakeAgent) => unknown;
const TURN_KINDS = ['room.created', 'participant.joined', 'entry.posted', 'read', 'status', 'turn.started', 'turn.completed'];

/**
 * Runs `steps` in a room with one agent, again and again, each time on a log that
 * fails at the next of their writes. Whichever it is, the room must hold just what
 * was saved, and take nothing more. `during` is what the agent does with geotalk's
 * tools in its turns. `from` is the log of a room to go on with, instead of a new
 * one. Returns the room from the run in which nothing failed.
 */
async function everyWriteFails(steps: Step[], kinds: string[], { during, from = [] }: { during?: (b: BoardRoom, turn: Turn, n: number) => void; from?: LoggedEvent[] } = {}): Promise<BoardRoom> {
  /** Runs all steps on a log that fails from write number `failAt` on. Each step runs even if an earlier one failed. */
  async function run(failAt: number) {
    const saved: LoggedEvent[] = structuredClone(from);
    let writes = 0;
    let b: BoardRoom;
    /** What open pages heard last. */
    let shown: ReturnType<BoardRoom['snapshot']> | undefined;
    const agent = new FakeAgent('A');
    agent.during = (turn, n) => during?.(b, turn, n);
    const hooks: Hooks = {
      log: {
        write(type, data) {
          if (++writes === failAt) throw new Error('disk full');
          saved.push(JSON.parse(JSON.stringify({ type, at: '2026-12-25T00:00:00.000Z', ...data })));
        },
      },
      onChange: (r) => {
        shown = r.snapshot();
      },
      newCode: () => CODE,
      makeAgent: () => agent,
      ...(during ? { describeAgent: () => ({ tools: ['post_message', 'read_messages'] }) } : {}),
    };
    try {
      b = from.length > 0 ? BoardRoom.restore('r', structuredClone(from), hooks) : BoardRoom.create('r', { settings: { turnLimit: 3, announceLabels: true, anonymous: true }, agents: [{ kind: 'echo' }] }, hooks);
    } catch (err) {
      assert.ok(err instanceof SaveError);
      return { saved, writes, room: null };
    }
    for (const step of steps) {
      const before = writes;
      try {
        await step(b, agent);
      } catch (err) {
        // Once it failed, a step can also be refused for what it no longer finds.
        assert.ok(b.blocked, String(err));
      }
      if (b.blocked && writes > failAt) assert.fail(`wrote again after the failure (${before} to ${writes})`);
    }
    await b.settled();
    return { saved, writes, room: b, hooks, shown };
  }

  const whole = await run(0);
  const written = new Set(whole.saved.map((e) => e.type));
  for (const kind of kinds) assert.ok(written.has(kind), `the steps write ${kind}`);
  assert.equal(whole.room?.status, 'stopped', 'every step ran');
  for (let failAt = 1; failAt <= whole.writes; failAt++) {
    const { saved, room, hooks, shown } = await run(failAt);
    assert.equal(saved.length, from.length + failAt - 1);
    if (!room) continue;
    assert.equal(room.blocked?.reason, 'disk full');
    assert.equal(room.approves, false);
    assert.equal(room.replying, null, 'no agent is left working');
    assert.deepEqual([shown?.blocked?.reason, shown?.active], ['disk full', null], 'and open pages know both');
    const again = BoardRoom.restore('r', saved, hooks);
    assert.deepEqual(held(room), held(again), `after write ${failAt} failed`);
  }
  return whole.room;
}

test('whichever write fails, a room holds just what was saved, and takes nothing more', async () => {
  /** Something of every kind that a room logs, except what comes with an agent's tools. */
  const steps: Step[] = [
    (b) => b.post(YOU, 'Opening'),
    (b) => b.settled(),
    (b) => b.join({ who: 'claude', via: 'app', link: 's1', temp: true }),
    (b) => b.readAs('temp-1'),
    (b) => b.post('temp-1', 'Now I have a name'),
    (b) => b.settled(),
    (b) => b.join({ who: 'claude', via: 'app', link: 's2' }),
    (b) => b.readAs(b.room.placeOf('claude', 's2')!.id, { rereadFrom: 1 }),
    (b) => b.join({ who: 'claude', via: 'app', link: 's3', temp: true }),
    (b) => b.relink(b.room.placeOf('claude', 's2')!.id, 's3'),
    (b) => b.relink('temp-1', 's3'),
    (b) => b.setApproveChanges(true),
    (b) => b.setAppPostLimit(7),
    (b) => b.rename('Another name'),
    (b) => b.remove('temp-1'),
    (b) => b.toldRemoved('temp-1'),
    (b) => b.letBack('temp-1'),
    (b) => b.runMore(1),
    (b) => b.settled(),
    (b) => b.stop(),
  ];
  await everyWriteFails(steps, [...TURN_KINDS, 'participant.promoted', 'participant.linked', 'participant.removed', 'participant.told', 'participant.returned', 'settings.changed', 'room.renamed']);
});

test('the same goes for what an agent does during its turn, and for replies that are cut off or fail', async () => {
  const steps: Step[] = [
    (b) => b.post(YOU, 'Opening'),
    (b) => b.settled(),
    (b, agent) => {
      agent.hold = true;
      b.share(b.room.entries.find((e) => e.visibility === 'private')!.seq, 'first line', 'share-1');
    },
    (b, agent) => until(() => agent.waiting),
    (b) => b.stopReply(),
    (b) => b.settled(),
    (b, agent) => {
      Object.assign(agent, { hold: false, failOn: agent.inputs.length + 1 });
      b.resume();
    },
    (b) => b.settled(),
    (b) => b.resume(),
    (b) => b.settled(),
    (b) => b.stop(),
  ];
  /** What went wrong in a tool call. Thrown there, it would only end the turn. */
  const wrong: string[] = [];
  const during = (b: BoardRoom, turn: Turn, n: number) => {
    /** One tool call. After a failed write the key is dead, so the calls after that come to nothing. */
    const call = (does: () => unknown) => {
      const before = b.postsLeftInTurn();
      if (!b.toolCall(turn.key)) {
        if (!b.blocked) wrong.push('the key was dead although everything could be saved');
        return;
      }
      if (b.blocked) wrong.push('the key was still good after something could not be saved');
      try {
        does();
      } catch (err) {
        if (!(err instanceof SaveError)) wrong.push(String(err));
        if (b.postsLeftInTurn() !== before) wrong.push('a post counted that was not saved');
      }
    };
    call(() => b.readInTurn(1, 1_000));
    call(() => b.postInTurn(`Post ${n}`, 'room', [YOU]));
    call(() => b.postInTurn(`Note ${n}: first line`, 'private'));
    call(() => b.readInTurn(undefined, 1_000));
  };
  const b = await everyWriteFails(steps, [...TURN_KINDS, 'turn.aborted', 'turn.failed'], { during });
  assert.deepEqual(wrong, []);
  const ends = b.room.entries.filter((e) => e.input !== undefined);
  assert.deepEqual(ends.map((e) => [e.turn, e.cut]), [[1, undefined], [2, 'You stopped this reply.'], [2, 'A broke'], [2, undefined]]);
  assert.equal(b.room.entries.filter((e) => e.shares).length, 1);
  assert.equal(b.room.entries.filter((e) => e.text.startsWith('Post ')).length, 4, 'the agent posted in each of its tries');
});

test('file changes go off at once when that cannot be saved, and stay off when the room works again', () => {
  const saved: LoggedEvent[] = [];
  let full = false;
  const hooks: Hooks = {
    log: {
      write(type, data) {
        if (full) throw new Error('disk full');
        saved.push(JSON.parse(JSON.stringify({ type, ...data })));
      },
    },
    onChange: () => {},
    makeAgent: () => new FakeAgent('A'),
  };
  const b = BoardRoom.create('r', { settings: { turnLimit: 1, announceLabels: true } }, hooks);
  full = true;
  assert.throws(() => b.setApproveChanges(true), SaveError);
  assert.equal(b.settings.approveChanges, false, 'on counts only once it is saved');
  full = false;

  const c = BoardRoom.restore('r', saved, hooks);
  c.setApproveChanges(true);
  full = true;
  c.setApproveChanges(false);
  assert.deepEqual([c.settings.approveChanges, c.blocked?.reason], [false, 'disk full']);
  assert.throws(() => BoardRoom.restore('r', saved, hooks).takeOver(c), SaveError, 'it still cannot be saved');
  full = false;
  const d = BoardRoom.restore('r', saved, hooks, 'retry');
  assert.equal(d.settings.approveChanges, true, 'all that the log knows');
  d.takeOver(c);
  assert.deepEqual([d.settings.approveChanges, d.room.entries.at(-1)?.text], [false, CHANGES_NOTICE.off]);
  assert.equal(BoardRoom.restore('r', saved, hooks).settings.approveChanges, false);
});

test('a notice about the switch that could not be saved comes once the room works again', () => {
  const saved: LoggedEvent[] = [];
  let left = Infinity;
  const hooks: Hooks = {
    log: {
      write(type, data) {
        if (left-- <= 0) throw new Error('disk full');
        saved.push(JSON.parse(JSON.stringify({ type, ...data })));
      },
    },
    onChange: () => {},
    makeAgent: () => new FakeAgent('A'),
  };
  const b = BoardRoom.create('r', { settings: { turnLimit: 1, announceLabels: true } }, hooks);
  left = 1; // the switch, but not the notice
  assert.throws(() => b.setApproveChanges(true), SaveError);
  left = Infinity;
  const c = BoardRoom.restore('r', saved, hooks, 'retry');
  c.takeOver(b);
  assert.deepEqual(c.room.entries.map((e) => e.text), [CHANGES_NOTICE.on]);
});

// ---- the server ---------------------------------------------------------------------

const as = (app: string, connection = `${app}-connection`) => ({ as: app, connection });

test('a room that cannot be saved refuses everything, tells waiting sessions, and Try again brings it back', async () => {
  const runs = folder();
  const d = disk();
  const s = await startBoard(runs, { append: d.append });
  const tool = (name: string, args: object = {}, app = 'claude', more: object = {}) => s.call('POST', `/api/tools/${name}`, { ...as(app), args, holdMs: 20, ...more });
  try {
    const { id } = (await s.call('POST', '/api/rooms', { opening: 'Hello', title: 'One' })).body;
    const other = (await s.call('POST', '/api/rooms', { opening: 'Hello', title: 'Two' })).body.id;
    const act = (name: string, body: object = {}) => s.call('POST', `/api/rooms/${id}/${name}`, body);
    for (const app of ['claude', 'codex']) for (const room of ['1', '2']) assert.equal((await tool('post_message', { room, text: `From ${room}` }, app)).status, 200);
    await act('approve-changes', { on: true });
    for (const room of ['1', '2']) await tool('read_messages', { room });
    const waiting = tool('wait_for_messages', {}, 'claude', { holdMs: 5_000 });

    Object.assign(d, { full: id, part: 25 });
    const failed = await act('post', { as: 'you', text: 'Lost?' });
    assert.equal(failed.status, 507);
    assert.doesNotMatch(failed.body.error, /ENOSPC|jsonl/, 'files are named only where you see it');
    const room = async () => (await s.call('GET', `/api/rooms/${id}`)).body;
    const stuck = await room();
    assert.match(stuck.blocked.reason, /ENOSPC/);
    assert.equal(stuck.entries.some((e: any) => e.text === 'Lost?'), false);

    const told = (await waiting).body;
    assert.deepEqual([told.status, told.room, told.mediator_can_approve_changes], ['cannot_save', '1', false]);
    assert.doesNotMatch(JSON.stringify(told), /ENOSPC/);
    assert.equal((await tool('wait_for_messages')).body.status, 'waiting', 'said once; the wait goes on for the other room');
    const again = tool('wait_for_messages', {}, 'claude', { holdMs: 5_000 });

    for (const [name, args] of [['read_messages', { room: '1' }], ['post_message', { room: '1', text: 'Hi' }]] as const) assert.equal((await tool(name, args)).status, 507);
    const listed = (await tool('list_rooms')).body.rooms.find((r: any) => r.room === '1');
    assert.equal(listed.mediator_can_approve_changes, false);
    assert.match(listed.cannot_save, /can't save this room/);
    assert.equal((await tool('read_messages', { room: '2' })).status, 200, 'other rooms go on');
    assert.equal((await act('try-again')).status, 507, 'the disk is still full');
    assert.ok((await room()).blocked);
    assert.equal((await act('approve-changes', { on: false })).status, 200, 'off works at once');

    d.full = '';
    const back = await act('try-again');
    assert.deepEqual([back.status, back.body.blocked, back.body.number, back.body.settings.approveChanges], [200, null, 1, false]);
    const heard = (await again).body;
    assert.deepEqual([heard.status, heard.room, heard.messages.at(-1).text], ['messages', '1', CHANGES_NOTICE.off]);
    assert.equal((await act('post', { as: 'you', text: 'Saved' })).status, 201);
    assert.equal((await act('try-again')).status, 200, 'nothing to do');

    const { events, skipped } = readLog(join(runs, `${id}.jsonl`));
    assert.ok(skipped >= 1);
    assert.ok(events.some((e) => e.type === 'log.recovered'));
    assert.deepEqual(events.filter((e) => e.type === 'entry.posted').map((e) => e.entry.seq), (await room()).entries.map((e: any) => e.seq));
    const refused = readLog(join(runs, 'board', 'connections.jsonl')).events.filter((e) => e.type === 'tool.refused');
    assert.ok(refused.every((e) => /ENOSPC/.test(e.why)) && refused.length === 2);
    assert.equal((await s.call('GET', `/api/rooms/${other}`)).body.blocked, null);
  } finally {
    await s.close();
  }
});

test('the same goes for an older room that comes to need a newer geotalk', async () => {
  const steps: Step[] = [
    (b, agent) => {
      agent.extra = { thinking: ['a thought'] };
      b.post(YOU, 'Go');
    },
    (b) => b.settled(),
    (b) => b.stop(),
  ];
  const b = await everyWriteFails(steps, ['room.reopened', 'room.needs', 'turn.completed'], { from: olderRoom(3) });
  assert.equal(b.format, 4);
});

test('a reply ends when what it posts cannot be saved, and after Try again the agent gets the same messages', async (t) => {
  const d = disk();
  const agent = new FakeAgent('A');
  let key: string | undefined;
  agent.during = (turn) => {
    key = turn.key;
  };
  agent.hold = true;
  const s = await startBoard(folder(), { append: d.append, deps: () => ({ describeAgent: () => ({ tools: ['post_message', 'read_messages'] }), makeAgent: () => agent }) });
  t.after(() => s.close());
  const { id } = (await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }], opening: 'Go' })).body;
  const act = (name: string, body: object = {}) => s.call('POST', `/api/rooms/${id}/${name}`, body);
  const use = (text: string) => s.call('POST', '/api/turn/post_message', { key, args: { text } });
  const live = () => s.board.rooms.get(id)!;

  assert.equal((await use('Saved.')).status, 200);
  d.full = id;
  const lost = await use('Lost.');
  assert.deepEqual([lost.status, lost.body.error], [507, BLOCKED_NOTE]);
  await live().settled();
  assert.equal(live().replying, null);
  assert.equal((await use('Too late.')).status, 409, 'its key is dead');
  assert.equal((await act('stop-reply')).status, 409);
  assert.equal((await act('share', { entry: 2, text: 'Saved.' })).status, 404, 'nothing private was saved');

  d.full = '';
  agent.hold = false;
  const { body } = await act('try-again');
  assert.deepEqual([body.status, body.blocked, body.active], ['paused', null, null]);
  assert.match(body.statusReason, /could not be saved for a while/);
  assert.equal((await use('Too late.')).status, 409, 'also in the room that took its place');
  await act('resume');
  await live().settled();
  assert.match(agent.inputs[1], /Your last turn here didn't finish\. What you posted or noted in it is still here: message 2\.[^]*\]\nGo$/);
  assert.deepEqual(live().room.entries.map((e) => [e.text, e.visibility]), [['Go', 'room'], ['Saved.', 'room'], ['A reply 2', 'room']]);
});

test('Try again keeps the room as it is when its log lost something', async () => {
  const runs = folder();
  const d = disk();
  const s = await startBoard(runs, { append: d.append });
  try {
    const { id } = (await s.call('POST', '/api/rooms', { opening: 'Hello' })).body;
    d.full = id;
    await s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'x' });
    d.full = '';
    const file = join(runs, `${id}.jsonl`);
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => !l.includes('entry.posted'));
    writeFileSync(file, lines.join('\n'));
    const r = await s.call('POST', `/api/rooms/${id}/try-again`, {});
    assert.deepEqual([r.status, r.body.error], [507, "The saved log lacks messages this room had, so geotalk doesn't go on with it."]);
    const room = (await s.call('GET', `/api/rooms/${id}`)).body;
    assert.deepEqual([room.entries.length, room.blocked !== null], [1, true]);
  } finally {
    await s.close();
  }
});

test('a stop cuts off every reply, also in rooms that cannot save their pause, and they come back paused', async (t) => {
  const runs = folder();
  const d = disk();
  let s = await startBoard(runs, { append: d.append, replyMs: 60_000 });
  t.after(() => s.close());
  const act = (id: string, name: string, body: object = {}) => s.call('POST', `/api/rooms/${id}/${name}`, body);
  const make = async () => (await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }], opening: 'Go' })).body.id;
  const names = ['fine', 'running', 'pausing', 'blocked', 'ended'];
  const ids: string[] = [];
  for (const _ of names) ids.push(await make());
  const [, running, pausing, blocked, ended] = ids;
  const rooms = ids.map((id) => s.board.rooms.get(id)!);
  await act(pausing, 'pause');
  await act(ended, 'stop');
  d.full = blocked;
  assert.equal((await act(blocked, 'rename', { title: 'x' })).status, 507);
  assert.deepEqual(rooms.map((b) => [b.status, b.blocked !== null]), [['running', false], ['running', false], ['pausing', false], ['running', true], ['stopped', false]]);

  d.fullToo = [running, pausing];
  await s.close();
  await Promise.all(rooms.map((b) => b.settled()));
  assert.deepEqual(rooms.map((b) => b.replying), [null, null, null, null, null], 'no agent outlives the server');
  assert.deepEqual(rooms.map((b) => b.blocked !== null), [false, true, true, true, false]);
  assert.equal(types(join(runs, 'board', 'connections.jsonl')).at(-1), 'server.stopped');

  s = await startBoard(runs);
  const after = await Promise.all(ids.map(async (id) => (await s.call('GET', `/api/rooms/${id}`)).body));
  assert.deepEqual(after.map((r) => [r.status, r.blocked]), [['paused', null], ['paused', null], ['paused', null], ['paused', null], ['stopped', null]]);
  for (const r of after.slice(0, 4)) assert.match(r.statusReason, /server stopped/);
});

test('a room whose number or first lines cannot be saved is not made', async () => {
  const runs = folder();
  const d = disk();
  const s = await startBoard(runs, { append: d.append });
  try {
    for (const full of ['rooms.jsonl', '.jsonl', '_']) {
      Object.assign(d, { full, part: 30 });
      assert.equal((await s.call('POST', '/api/rooms', { opening: 'Hello' })).status, 507);
    }
    assert.deepEqual((await s.call('GET', '/api/rooms')).body, []);
    assert.deepEqual(readdirSync(runs).filter((n) => n.endsWith('.jsonl')), []);
    d.full = '';
    assert.equal((await s.call('POST', '/api/rooms', { opening: 'Hello' })).body.number, 2, 'the number it had used up stays unused');
  } finally {
    await s.close();
  }
});

test('a new room never touches the file of another one, also when its id is taken and making it fails', async (t) => {
  const runs = folder();
  const d = disk();
  const ids = ['taken', 'taken', 'on-disk', 'free', 'taken', 'on-disk', 'free', 'failing', 'taken', 'last'];
  const s = await startBoard(runs, { append: d.append, newId: () => ids.shift()! });
  t.after(() => s.close());
  const make = (body: object = {}) => s.call('POST', '/api/rooms', { title: 'New', opening: 'Hello', ...body });
  assert.equal((await make({ title: 'First' })).body.id, 'taken');
  // Not a room geotalk knows of: it came after the start.
  writeFileSync(join(runs, 'on-disk.jsonl'), 'someone else\'s\n');
  const bytes = () => ['taken', 'on-disk'].map((id) => readFileSync(join(runs, `${id}.jsonl`), 'utf8'));
  const before = bytes();
  assert.deepEqual([(await make()).body.id, bytes()], ['free', before]);

  Object.assign(d, { full: 'failing', part: 10 });
  assert.equal((await make()).status, 507);
  d.full = 'rooms.jsonl';
  assert.equal((await make()).status, 507, 'its number fails');
  assert.deepEqual(bytes(), before);
  assert.deepEqual(readdirSync(runs).filter((n) => n.endsWith('.jsonl')).sort(), ['free.jsonl', 'on-disk.jsonl', 'taken.jsonl'], 'only the files made for the failed ones are gone');
  const rooms = (await s.call('GET', '/api/rooms')).body;
  assert.deepEqual(rooms.map((r: any) => [r.id, r.number]).sort(), [['free', 2], ['taken', 1]]);
});

test('file changes start off after every restart, also when that cannot be saved', async (t) => {
  const runs = folder();
  let s = await startBoard(runs);
  t.after(() => s.close());
  const { id } = (await s.call('POST', '/api/rooms', { opening: 'Hello' })).body;
  const file = join(runs, `${id}.jsonl`);
  const room = async () => (await s.call('GET', `/api/rooms/${id}`)).body;
  await s.call('POST', `/api/rooms/${id}/approve-changes`, { on: true });
  await s.close();

  const d = disk();
  d.full = id;
  s = await startBoard(runs, { append: d.append });
  assert.deepEqual([(await room()).settings.approveChanges, (await room()).blocked !== null], [false, true]);
  await s.close();

  s = await startBoard(runs);
  assert.deepEqual([(await room()).settings.approveChanges, (await room()).entries.at(-1).text, (await room()).entries.at(-1).notice], [false, CHANGES_NOTICE.restarted, true]);
  await s.close();
  const size = readFileSync(file).length;
  s = await startBoard(runs);
  assert.equal(readFileSync(file).length, size, 'said once');
});

test('a call that cannot be logged is refused; switching off still works, and is saved later', async () => {
  const runs = folder();
  const d = disk();
  const s = await startBoard(runs, { append: d.append });
  const access = (app: string, on: boolean) => s.call('POST', `/api/connections/${app}/access`, { on });
  const stateOf = (r: any, app: string) => r.body.apps.find((a: any) => a.app === app);
  const file = join(runs, 'board', 'connections.jsonl');
  try {
    assert.equal((await s.call('POST', '/api/tools/list_rooms', { ...as('claude'), args: {} })).status, 200);
    assert.equal(stateOf(await access('codex', false), 'codex').on, false);
    d.full = 'connections';
    const call = await s.call('POST', '/api/tools/list_rooms', { ...as('claude'), args: {} });
    assert.equal(call.status, 507);
    assert.doesNotMatch(call.body.error, /ENOSPC/);
    assert.match(s.board.connections.problem!.reason, /ENOSPC/);
    assert.equal(stateOf(await access('claude', false), 'claude').on, false, 'off at once');
    assert.equal((await access('codex', true)).status, 507);
    assert.equal(stateOf(await s.call('GET', '/api/connections'), 'codex').on, false, 'on counts only once it is saved');
    s.board.connections.bye('claude-connection');
    s.board.connections.retry();
    assert.ok(s.board.connections.problem);
    d.full = '';
    s.board.connections.retry();
    assert.equal(s.board.connections.problem, null);
    assert.deepEqual(types(file).slice(-3), ['access.changed', 'connection.closed', 'log.writable'], 'what was owed, in order');
  } finally {
    await s.close();
  }
});

test('after a stop that was not clean, the apps stay off until you switch them on', async (t) => {
  const runs = folder();
  const file = join(runs, 'board', 'connections.jsonl');
  const d = disk();
  const states = (s: any) => s.board.connections.snapshot().map((a: any) => [a.on, a.offBecause]);
  let s = await startBoard(runs, { append: d.append });
  t.after(() => s.close());
  assert.deepEqual(states(s), [[true, undefined], [true, undefined]]);
  // You switch one off, it can't be saved, and geotalk stops: no clean stop is recorded.
  d.full = 'connections';
  await s.call('POST', '/api/connections/codex/access', { on: false });
  await s.close();
  assert.equal(types(file).at(-1), 'server.started');

  s = await startBoard(runs);
  assert.deepEqual(states(s), [[false, 'unclean stop'], [false, 'unclean stop']]);
  const call = () => s.call('POST', '/api/tools/list_rooms', { ...as('claude'), args: {} });
  assert.match((await call()).body.error, /started with the Claude app switched off/);
  await s.call('POST', '/api/connections/claude/access', { on: true });
  assert.equal((await call()).status, 200);
  await s.close();

  s = await startBoard(runs);
  assert.deepEqual(states(s), [[true, undefined], [false, undefined]], 'a clean stop keeps the switches');
  await s.close();

  // The start itself can't be saved.
  d.full = 'connections';
  s = await startBoard(runs, { append: d.append });
  assert.deepEqual(states(s)[0], [false, 'start not saved']);
  assert.equal((await call()).status === 200, false);
  d.full = '';
  s.board.connections.retry();
  assert.deepEqual(types(file).slice(-4), ['server.started', 'access.changed', 'connection.opened', 'log.writable'], 'what was owed, in order');
});

test('a switch to on that failed is off after a restart, even if its line got into the file', async (t) => {
  const runs = folder();
  const d = disk();
  let s = await startBoard(runs, { append: d.append });
  t.after(() => s.close());
  const on = () => s.board.connections.snapshot().map((a) => a.on);
  await s.call('POST', '/api/connections/codex/access', { on: false });
  Object.assign(d, { full: 'connections', part: -1 });
  assert.equal((await s.call('POST', '/api/connections/codex/access', { on: true })).status, 507);
  d.full = '';
  await s.close();
  s = await startBoard(runs);
  assert.deepEqual(on(), [true, false]);
});

test('a run whose start is never saved can change nothing, so the next one goes by the last saved switches', async (t) => {
  const runs = folder();
  const d = disk();
  let s = await startBoard(runs, { append: d.append });
  t.after(() => s.close());
  const access = (app: string, on: boolean) => s.call('POST', `/api/connections/${app}/access`, { on });
  const on = () => s.board.connections.snapshot().map((a) => a.on);
  await access('codex', false);
  await s.close();
  const before = readFileSync(join(runs, 'board', 'connections.jsonl'));

  d.full = 'connections';
  s = await startBoard(runs, { append: d.append });
  assert.deepEqual(on(), [false, false]);
  for (const app of ['claude', 'codex']) for (const to of [true, false]) assert.equal((await access(app, to)).status, 507, 'also for off, so you see that it did not count');
  assert.equal((await s.call('POST', '/api/tools/list_rooms', { ...as('claude'), args: {} })).status, 507);
  await s.close();
  assert.deepEqual(readFileSync(join(runs, 'board', 'connections.jsonl')), before);

  d.full = '';
  s = await startBoard(runs, { append: d.append });
  assert.deepEqual(on(), [true, false]);
});

test('a log that was never finished being made is not opened as a room', async () => {
  const runs = folder();
  mkdirSync(runs, { recursive: true });
  const file = join(runs, '2026-12-25_000000_abcd.jsonl');
  writeFileSync(file, '{"type":"room.created","format":3,"id":"x","settings":{}}\n');
  writeFileSync(join(runs, '2026-12-25_000001_abcd.jsonl'), ''); // stopped even before the first line
  const s = await startBoard(runs);
  assert.deepEqual((await s.call('GET', '/api/rooms')).body, []);
  await s.close();
  assert.ok(existsSync(file));
});
