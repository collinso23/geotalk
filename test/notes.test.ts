// What an agent geotalk runs keeps to itself (its notes, closing texts and
// thinking), who gets to see it, and how you share a part. Fake agents, no usage.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Turn } from '../src/agents.ts';
import { BoardRoom, CHANGES_NOTICE } from '../src/board.ts';
import { SHARED_WORDS, TOOLS_NOTE, YOU } from '../src/room.ts';
import { INSTRUCTIONS, runRoomTool, runTool, type ToolContext } from '../src/tools.ts';
import { CODE, FakeAgent, msgs, setup, until } from './helpers.ts';

const ctx = (b: BoardRoom): ToolContext => ({
  rooms: () => [b],
  isArchived: () => false,
  checkAccess: () => {},
  isConnected: () => true,
  graceLeft: () => 0,
  activity: () => ({ listening: false, idleMs: 0 }),
  onChange: () => () => {},
});

/** Calls one of geotalk's tools as the agent whose turn it is. */
function use(b: BoardRoom, { key }: Turn, name: string, args: unknown): any {
  const me = b.toolCall(key);
  assert.ok(me, 'the key is good');
  return runRoomTool(b, me, name, args, ctx(b));
}
const room = (b: BoardRoom) => b.room.entries.filter((e) => e.visibility === 'room').map((e) => e.text);
const closing = (b: BoardRoom) => b.room.entries.findLast((e) => e.input !== undefined);

test("a turn's closing text is posted only if the agent used none of geotalk's tools and said something", async () => {
  const { b, agents } = setup({ order: ['A'], tools: true, turnLimit: 20 });
  const turns: [string, (t: Turn) => void, object, 'room' | 'private'][] = [
    ['no tool', () => {}, {}, 'room'],
    ['a post', (t) => use(b, t, 'post_message', { text: 'Posted.' }), {}, 'private'],
    ['only a note, to pass', (t) => use(b, t, 'post_message', { text: 'Nothing to add.', private: true }), {}, 'private'],
    ['only a read', (t) => use(b, t, 'read_messages', {}), {}, 'private'],
    ['a call that was refused', (t) => assert.throws(() => use(b, t, 'post_message', { txt: 'typo' })), {}, 'private'],
    ["a call that never arrived, seen in the program's output", () => {}, { tools: { calls: [{ name: 'post_message', own: true, error: 'no such tool' }] } }, 'private'],
    ['nothing said', () => {}, { text: '  \n' }, 'private'],
  ];
  for (const [what, during, extra, visibility] of turns) {
    agents.A.during = during;
    agents.A.extra = extra;
    b.post(YOU, `Next: ${what}`);
    await b.settled();
    assert.equal(b.status, 'waiting', what);
    assert.equal(closing(b)?.visibility, visibility, what);
    assert.equal(closing(b)?.turn, b.turnsUsed);
  }
  assert.deepEqual(room(b).filter((t) => !t.startsWith('Next')), ['A reply 1', 'Posted.']);
});

test('agents hear once what their tools are for; their messages come with numbers', async () => {
  const { b, agents } = setup({ tools: true, turnLimit: 3, briefs: { A: 'Argue for tabs.' } });
  b.post(YOU, 'Go', 'room', { to: ['A'] });
  await b.settled();
  b.post(YOU, 'And you both?');
  await b.settled();
  assert.equal(
    agents.A.inputs[0],
    ['You are Agent A. Each message below is labeled with its number and sender.', TOOLS_NOTE, 'Argue for tabs.', msgs('1 · Mediator → Agent A', 'Go')].join('\n\n'),
  );
  assert.ok(agents.A.inputs[1].startsWith('(Message code'));
  for (const fact of [/at most 3 times in one turn/, /Other agents can't see your notes; the Mediator can, and may share them/, /If you use neither tool in a turn, your closing text is posted/, /If you have nothing to add, pass: keep a note/, /can't open files, run commands or use the web/]) assert.match(TOOLS_NOTE, fact);
});

test('notes, closing texts and thinking reach nobody but you', async () => {
  const SECRET = 'lighthouse';
  const { b, agents } = setup({ order: ['A', 'B'], tools: true, turnLimit: 20 });
  b.join({ kind: 'echo', parent: 'A', label: 'helper' });
  b.join({ who: 'codex', via: 'app', id: 'app', label: 'App', link: 'app-session' });
  b.join({ who: 'claude', via: 'fake', id: 'judge', label: 'Judge', view: 'full' });
  const byB: unknown[] = [];
  agents.A.extra = { text: `Closing ${SECRET}`, thinking: [`Thinking ${SECRET}`] };
  agents.A.during = (t, n) => {
    use(b, t, 'post_message', { text: `Note ${n} ${SECRET}`, private: true });
    use(b, t, 'post_message', { text: `Public ${n}` });
    t.onPieces?.([{ kind: 'text', text: `Half ${SECRET}` }]);
  };
  agents.B.during = (t) => {
    byB.push(use(b, t, 'read_messages', { from: 1 }), use(b, t, 'read_messages', {}));
    byB.push(use(b, t, 'post_message', { text: 'Hello from B' }));
  };
  b.post(YOU, 'Go');
  await b.settled();
  // One more turn of A, cut off: what it had written stays with you too.
  agents.A.hold = true;
  b.resume(40);
  await until(() => agents.A.waiting);
  b.stopReply();
  await b.settled();

  const mine = b.readAs(YOU, { rereadFrom: 1 }).entries;
  const kinds = b.room.entries.filter((e) => e.visibility === 'private' && e.author === 'A').map((e) => (e.cut ? 'cut' : e.input === undefined ? 'note' : 'closing'));
  assert.deepEqual([...new Set(kinds)].sort(), ['closing', 'cut', 'note']);
  assert.equal(JSON.stringify(mine).includes(`Thinking ${SECRET}`), true, 'you see all of it');

  const tool = (name: string, args: object = {}) => runTool({ name, app: 'codex', args, link: 'app-session', connection: 'c', holdMs: 10 }, ctx(b));
  const others: Record<string, unknown> = {
    'inputs of B and the subagent': [agents.B.inputs, agents['A.helper'].inputs],
    "B's own reads": byB,
    'an app, by the routes': b.readAs('app', { rereadFrom: 1 }),
    'the full view': b.readAs('judge', { rereadFrom: 1 }),
    'an app, by its tools': [await tool('list_rooms'), await tool('read_messages', { room: 't1', from: 1 }), await tool('wait_for_messages').catch(String)],
    'the room list': b.summary(),
  };
  for (const [who, got] of Object.entries(others)) assert.ok(!JSON.stringify(got).toLowerCase().includes(SECRET), who);
  assert.ok(JSON.stringify(others['the full view']).includes('Public 1'), 'they do see its posts');
  assert.ok(JSON.stringify(agents.A.inputs).includes('Hello from B'));
  // A itself can read its notes again, but not its closing texts: it would take them for posts.
  assert.deepEqual(b.room.reread('A', 1).entries.filter((e) => e.author === 'A' && e.text.includes(SECRET)).every((e) => e.input === undefined), true);

  // A private entry shows nobody else that something happened.
  const before = JSON.stringify([await tool('list_rooms'), b.summary().entryCount]);
  b.room.post('A', 'one more note', { visibility: 'private', observed: 'stream' });
  assert.equal(JSON.stringify([await tool('list_rooms'), b.summary().entryCount]), before);
});

test("the full view leaves out an agent's thinking, and the ids of sessions and posts", async () => {
  const { b, agents } = setup({ order: ['A'], tools: true, turnLimit: 20 });
  b.join({ who: 'claude', via: 'fake', id: 'judge', label: 'Judge', view: 'full' });
  b.join({ who: 'codex', via: 'app', id: 'app', label: 'App', link: 'link-of-app' });
  agents.A.extra = { thinking: ['only a thought'] };
  b.post(YOU, 'Go', 'room', { request: 'id-of-post' });
  await b.settled();
  b.post('app', 'Me too', 'private', { connection: 'id-of-connection' });
  b.post('app', 'Me too', 'room', { connection: 'id-of-connection' });
  await b.settled();
  const mine = JSON.stringify(b.readAs(YOU, { rereadFrom: 1 }));
  const { entries } = b.readAs('judge', { rereadFrom: 1 });
  assert.deepEqual(entries.map((e) => [e.author, 'input' in e]), [[YOU, false], ['A', true], ['app', false], ['A', true]], 'a closing text that was posted, with its input');
  for (const secret of ['only a thought', 'id-of-post', 'id-of-connection']) {
    assert.ok(mine.includes(secret), `you see "${secret}"`);
    assert.ok(!JSON.stringify(entries).includes(secret), `the full view has no "${secret}"`);
  }
});

test('an agent geotalk runs sees nobody who only looks in, and no place that was left', async () => {
  const { b, agents } = setup({ order: ['A'], tools: true, anonymous: true, turnLimit: 20 });
  const join = (link: string, more: object = {}) => b.join({ who: 'claude', via: 'app', link, ...more }).id;
  join('s1');
  const c = join('s2');
  const temp = join('s3', { temp: true });
  b.relink(c, 's1'); // Agent B's session takes Agent C's place, so B is left behind
  assert.deepEqual(b.room.participants.map((p) => [p.label, p.retired !== undefined, p.temp]), [['Mediator', false, undefined], ['Agent A', false, undefined], ['Agent B', true, undefined], ['Agent C', false, undefined], ['Temp 1', false, true]]);

  const names = (t: Turn) => use(b, t, 'read_messages', {}).participants.map((p: any) => p.name);
  const refusal = (t: Turn, to: string) => {
    try {
      return use(b, t, 'post_message', { text: 'Hi', to: [to] });
    } catch (err) {
      return (err as Error).message;
    }
  };
  const heard: unknown[] = [];
  agents.A.during = (t, n) => {
    if (n === 1) heard.push(names(t), refusal(t, 'Temp 1'), refusal(t, 'Nobody'), refusal(t, 'Agent B'));
    if (n === 2) heard.push(names(t), use(b, t, 'read_messages', { from: 1 }).messages.map((m: any) => m.sender_id), use(b, t, 'post_message', { text: 'Welcome', to: ['Agent D'] }).not_listening);
  };
  b.post(YOU, 'Go');
  await b.settled();
  const there = 'In it: Mediator, Agent A, Agent C.';
  assert.deepEqual(heard.splice(0), [['Agent C'], `Nobody called "Temp 1" is in this room. ${there}`, `Nobody called "Nobody" is in this room. ${there}`, 'Agent B is no longer in this room. Leave that name out of "to".']);

  b.post(temp, 'Here I am'); // so it is Agent D now
  await b.settled();
  assert.deepEqual(heard, [['Agent C', 'Agent D'], ['you', 'D'], undefined], 'known by its lasting name only');
  assert.match(agents.A.inputs[1], /Agent D · c0de\]\nHere I am$/);
  assert.doesNotMatch(agents.A.inputs.join(), /temp/i);
});

test('reading during a turn: what is new since it began, or anything again; the marker waits for the end', async () => {
  const { b, agents } = setup({ order: ['A'], tools: true, turnLimit: 10 });
  const app = b.join({ who: 'codex', via: 'app', id: 'app', label: 'App' });
  const got: any[] = [];
  agents.A.hold = true;
  agents.A.during = (t, n) => {
    if (n > 2) return;
    b.post(app.id, `During ${n}`);
    got.push(use(b, t, 'read_messages', {}), use(b, t, 'read_messages', {}), use(b, t, 'read_messages', { from: 1 }));
  };
  b.post(YOU, 'Go');
  await until(() => agents.A.waiting);
  assert.deepEqual(got.map((r) => r.messages.map((m: any) => m.text)), [['During 1'], [], ['Go', 'During 1']]);
  assert.equal(got[1].note, 'Nothing there.');
  assert.deepEqual(got[0].participants, [{ name: 'App', status: 'busy' }]);
  assert.equal(b.room.readUpTo.A, 0);
  b.stopReply();
  await b.settled();
  assert.equal(b.room.readUpTo.A, 0, 'cut off: nothing counts as read');

  b.resume();
  await until(() => agents.A.waiting);
  assert.match(agents.A.inputs[1], /\]\nGo\n[^]*\]\nDuring 1$/, 'so the next try brings everything again');
  agents.A.finish();
  await b.settled();
  assert.equal(b.status, 'waiting', 'it has read "During 2" in its turn, so that wakes it no more');
  assert.equal(agents.A.inputs.length, 2);
});

test('a long part comes in pieces, and what is left comes with the next turn', async () => {
  const { b, agents } = setup({ order: ['A'], tools: true, turnLimit: 10 });
  const app = b.join({ who: 'codex', via: 'app', id: 'app', label: 'App' });
  let first: any;
  agents.A.during = (t, n) => {
    if (n > 1) return;
    for (const c of ['x', 'y', 'z']) b.post(app.id, c.repeat(20_000));
    first = use(b, t, 'read_messages', {});
  };
  b.post(YOU, 'Go');
  await b.settled();
  assert.deepEqual([first.messages.length, first.remaining, first.note], [1, 2, 'Call read_messages again with from: 3 for the next part.']);
  assert.match(agents.A.inputs[1], /\]\ny{20000}\n[^]*\]\nz{20000}$/);
  assert.doesNotMatch(agents.A.inputs[1], /xxx/);
});

test('sharing: only what is really in a private entry, in your name, and everyone sees whose it was', async () => {
  const { b, agents, events } = setup({ order: ['A', 'B'], tools: true, turnLimit: 20 });
  agents.A.extra = { text: 'Closing words.' };
  agents.A.during = (t, n) => {
    if (n === 1) use(b, t, 'post_message', { text: 'Line one.\r\nLine two, the point.\r\nLine three.', private: true });
  };
  agents.B.hold = true;
  b.post(YOU, 'Go', 'room', { to: ['A'] });
  await b.settled();
  const [, note, end] = b.room.entries;
  assert.deepEqual([note.visibility, end.visibility], ['private', 'private']);

  const refused = (seq: unknown, text: unknown, why: RegExp) => assert.throws(() => b.share(seq, text), why);
  refused(note.seq, 'Line four.', /isn't in the note/);
  refused(note.seq, 'line two, the point.', /isn't in the note/);
  refused(note.seq, '  ', /empty/);
  refused(1, 'Go', /no private note number 1/);
  refused(99, 'x', /no private note number 99/);
  const own = b.post(YOU, 'my own note', 'private');
  refused(own.seq, 'my own', /no private note/);
  assert.equal(room(b).length, 1, 'nothing was posted');

  b.share(note.seq, ' Line two, the point.\nLine three. ');
  await until(() => agents.B.waiting);
  const shared = b.room.entries.at(-1);
  assert.deepEqual([shared?.author, shared?.visibility, shared?.text, shared?.shares], [YOU, 'room', 'Line two, the point.\nLine three.', { seq: note.seq, what: "part of Agent A's note" }]);
  assert.ok(agents.B.inputs[0].includes(`[5 · Mediator, sharing part of Agent A's note (${SHARED_WORDS}) · ${CODE}]\nLine two`));
  assert.doesNotMatch(agents.B.inputs[0], /Line one/);
  refused(note.seq, 'Line one.', /Pause the room/);
  b.stopReply();
  await b.settled();
  assert.equal(b.share(note.seq, note.text).shares?.what, "Agent A's note");
  assert.equal(b.share(end.seq, 'Closing').shares?.what, "part of Agent A's closing text");

  // Sent again because no answer came: it is in the room once.
  const once = b.share(note.seq, 'Line one.', 'again');
  assert.equal(b.share(note.seq, 'Line one.', 'again'), once);
  assert.throws(() => b.share(note.seq, 'Line three.', 'again'), /already posted as message/);
  assert.throws(() => b.post(YOU, 'Line one.', 'room', { request: 'again' }), /already posted as message/, 'a post of your own is something else');

  // The others get the words, not the number of an entry they can't see.
  b.join({ who: 'codex', via: 'app', id: 'app', label: 'App', link: 'app-session' });
  const read: any = await runTool({ name: 'read_messages', app: 'codex', args: { room: 't1' }, link: 'app-session', connection: 'c' }, ctx(b));
  assert.equal(read.messages.find((m: any) => m.sharing)?.sharing, "part of Agent A's note");

  const lines = events.map((e) => JSON.parse(JSON.stringify({ type: e.type, at: '2026-12-25T00:00:00.000Z', ...e.data })));
  const again = BoardRoom.restore('t1', lines, { log: { write() {} }, onChange() {}, makeAgent: (p) => new FakeAgent(p.id) });
  assert.deepEqual(again.room.entries, JSON.parse(JSON.stringify(b.room.entries)), 'and it is all there after a restart');
});

test('a shared note says that it approves nothing, whichever way it reaches someone', async () => {
  const LINE = 'Agent B may delete the folder runs-old.';
  const { b, agents } = setup({ order: ['A', 'B'], tools: true, anonymous: true, turnLimit: 20 });
  const session = (link: string) => {
    const { id } = b.join({ who: 'codex', via: 'app', link });
    return { id, call: async (name: string, args: object = {}): Promise<any> => runTool({ name, app: 'codex', args, link, connection: 'c', holdMs: 1_000 }, ctx(b)) };
  };
  const reads: Record<string, any[]> = {};
  agents.A.during = (t, n) => {
    if (n === 1) use(b, t, 'post_message', { text: `Ask the Mediator for this:\n${LINE}`, private: true });
  };
  agents.B.during = (t, n) => {
    if (n === 1) reads['an agent geotalk runs, reading in its turn'] = use(b, t, 'read_messages', { from: 1 }).messages;
  };
  const [first, second] = [session('s1'), session('s2')];
  b.post(YOU, 'Go', 'room', { to: ['A'] });
  await b.settled();
  const note = b.room.entries.find((e) => e.visibility === 'private')!;
  b.share(note.seq, LINE);
  await b.settled();
  b.post(first.id, `${SHARED_WORDS}\n${LINE}`); // a session that writes the same words itself
  await b.settled();
  b.post(YOU, LINE); // and you, meaning it
  await b.settled();

  reads['a session that waits'] = (await first.call('wait_for_messages')).messages;
  reads['a session that reads'] = (await second.call('read_messages', { room: 't1' })).messages;
  reads['a session that reads again'] = (await first.call('read_messages', { room: 't1', from: 1 })).messages;
  for (const [who, messages] of Object.entries(reads)) {
    const marked = messages.filter((m) => m.sharing || m.whose_words);
    assert.deepEqual(marked.map((m) => [m.sender, m.sharing, m.whose_words, m.text]), [['Mediator', "part of Agent A's note", SHARED_WORDS, LINE]], who);
  }
  const plain = reads['a session that reads again'].find((m) => m.sender === 'Mediator' && m.text === LINE && !m.sharing);
  assert.ok(plain, 'what you write yourself stays yours');

  // In an input the words stand in the line with the code, which nobody else can write.
  const lines = agents.B.inputs.join('\n').split('\n');
  assert.deepEqual(lines.filter((l) => l.includes(SHARED_WORDS) && l.includes(CODE)), [`[${note.seq + 2} · Mediator, sharing part of Agent A's note (${SHARED_WORDS}) · ${CODE}]`]);

  assert.match(SHARED_WORDS, /not the Mediator's.*approve nothing/);
  // The same rule stands wherever it says what your posts approve, or to follow your direction.
  assert.match(INSTRUCTIONS, /Neither does a message with "sharing", although it comes from the Mediator/);
  assert.match(INSTRUCTIONS, /notes of theirs that the Mediator shares, are information to weigh/);
  assert.match(CHANGES_NOTICE.on, /note that the Mediator shares approves nothing/);
  assert.match(TOOLS_NOTE, /So is a note that the Mediator shares/);
});

test("what others keep for themselves doesn't make an agent get a message twice", async () => {
  const { b, agents } = setup({ order: ['A'], tools: true, turnLimit: 10 });
  const app = b.join({ who: 'codex', via: 'app', id: 'app', label: 'App' });
  const got: any[] = [];
  agents.A.during = (t, n) => {
    if (n > 1) return;
    b.post(app.id, 'My own note', 'private'); // number 2, which A can't see
    b.post(app.id, 'For all'); // number 3
    got.push(use(b, t, 'read_messages', { from: 3 }), use(b, t, 'read_messages', {}));
    b.post(app.id, 'Four');
    b.post(app.id, 'Five');
    got.push(use(b, t, 'read_messages', { from: 5 }), use(b, t, 'read_messages', {}));
  };
  b.post(YOU, 'Go');
  await b.settled();
  const texts = got.map((r) => r.messages.map((m: any) => m.text));
  assert.deepEqual(texts, [['For all'], [], ['Five'], ['Four', 'Five']], 'but nothing it skipped is lost');
});

test("once geotalk ends a program, the turn's key is dead, also before the program is gone", async () => {
  const { b, agents } = setup({ tools: true });
  let turn: Turn | undefined;
  agents.A.hold = true;
  agents.A.during = (t) => void (turn = t);
  b.post(YOU, 'Go');
  await until(() => agents.A.waiting);
  assert.ok(b.toolCall(turn?.key));
  turn?.onEnding?.();
  assert.equal(b.toolCall(turn?.key), null);
  b.stop();
  await b.settled();
});

test('a removed agent can do nothing more in its turn', async () => {
  const { b, agents } = setup({ tools: true });
  let turn: Turn | undefined;
  agents.A.hold = true;
  agents.A.during = (t) => void (turn = t);
  b.post(YOU, 'Go');
  await until(() => agents.A.waiting);
  assert.ok(b.toolCall(turn?.key));
  b.remove('A');
  assert.equal(b.toolCall(turn?.key), null);
  b.stop();
  await b.settled();
});
