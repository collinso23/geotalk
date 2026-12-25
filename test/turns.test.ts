// Whole turns of agents geotalk runs, on a real board: the library, the tool
// server (src/mcp.ts --room), the routes and the room together. stand-in.ts
// plays Claude Code and Codex, so there is no model and no usage.

import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Agent, Piece } from '../src/agents.ts';
import type { BoardRoom } from '../src/board.ts';
import { ClaudeAgent } from '../src/claude.ts';
import { CodexAgent } from '../src/codex.ts';
import { PROJECT_ROOT } from '../src/config.ts';
import { readLog } from '../src/log.ts';
import { MAX_TURN_POSTS } from '../src/room.ts';
import { ROOM_TOOLS, TURN_OVER } from '../src/tools.ts';
import { startBoard } from './board-server.ts';
import { eventually } from './helpers.ts';
import type { Seen, Step } from './stand-in.ts';

type Kind = 'claude' | 'codex';
interface Options {
  /** Go on with the rooms of an earlier board. */
  runsDir?: string;
  timeoutMs?: number;
  /** Without them, as in rooms from before agents had tools. */
  tools?: false;
  toolProgram?: string;
}

/** A board whose agents are the stand-in. `scripts` says what each does, by its name in the room, turn by turn. */
async function start(scripts: Record<string, Step[][]>, options: Options = {}) {
  const runsDir = options.runsDir ?? mkdtempSync(join(tmpdir(), 'geotalk-turns-'));
  const folder = (roomId: string, id: string) => join(runsDir, 'work', roomId, id);
  const s = await startBoard(runsDir, {
    deps: (port) => ({
      agentInfo: (['claude', 'codex'] as const).map((kind) => ({ kind, label: kind, path: 'stand-in', version: '1', available: true, models: [] })),
      describeAgent: () => (options.tools === false ? {} : { tools: ROOM_TOOLS.map((t) => t.name) }),
      makeAgent: (roomId, p, resume) => {
        const cwd = folder(roomId, p.id);
        mkdirSync(cwd, { recursive: true });
        if (scripts[p.id]) writeFileSync(join(cwd, 'script.json'), JSON.stringify(scripts[p.id]));
        const toolServer = { command: process.execPath, args: [options.toolProgram ?? join(PROJECT_ROOT, 'src', 'mcp.ts'), '--room', '--port', String(port())] };
        const o = { command: [process.execPath, join(import.meta.dirname, 'stand-in.ts'), String(p.agent?.kind)], cwd, model: '', timeoutMs: options.timeoutMs ?? 30_000, resume, toolServer };
        return p.agent?.kind === 'claude' ? new ClaudeAgent(o) : new CodexAgent(o);
      },
    }),
  });
  const post = (id: string, text: string) => s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text });
  return {
    ...s,
    runsDir,
    post,
    /** Makes a room with these agents, posts in it, and gives it back. */
    room: async (kinds: Kind[], opening: string, more: object = {}): Promise<BoardRoom> => {
      const { body } = await s.call('POST', '/api/rooms', { agents: kinds.map((kind) => ({ kind })), ...more });
      const b = s.board.rooms.get(body.id) as BoardRoom;
      await post(b.id, opening);
      return b;
    },
    seen: (b: BoardRoom, id: string): Seen[] => {
      const file = join(folder(b.id, id), 'seen.jsonl');
      return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    },
    file: (b: BoardRoom, id: string, name: string) => join(folder(b.id, id), name),
    log: (b: BoardRoom) => readFileSync(join(runsDir, `${b.id}.jsonl`), 'utf8'),
  };
}

/** Collects what an open page is sent. */
async function listen(port: number) {
  const stop = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: stop.signal });
  const events: any[] = [];
  const done = (async () => {
    let rest = '';
    for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
      const parts = (rest + chunk).split('\n\n');
      rest = parts.pop() ?? '';
      for (const p of parts) if (p.startsWith('data: ')) events.push(JSON.parse(p.slice(6)));
    }
  })().catch(() => {});
  return { events, stop: () => (stop.abort(), done) };
}

const running = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const SECRET = 'the lighthouse plan';

for (const kind of ['claude', 'codex'] as const) {
  test(`${kind}: a turn with a post, a note and a closing text, followed live`, async () => {
    process.env.CLAUDE_CODE_SESSION_ID = 'not-for-agents';
    const s = await start({
      A: [
        [
          { think: 'They want a greeting.' },
          { say: 'Let me look.' },
          { use: 'read_messages', args: { from: 1 } },
          { use: 'post_message', args: { text: 'Hello.', to: ['Mediator'] } },
          { use: 'post_message', args: { text: `Note: ${SECRET}.`, private: true } },
          { say: `Done. I kept ${SECRET} to myself.` },
        ],
      ],
    });
    const page = await listen(s.port);
    try {
      const b = await s.room([kind], 'Say hello.');
      await b.settled();
      assert.equal(b.status, 'waiting', b.lastError);

      const [, post, note, closing, ...more] = b.room.entries;
      assert.deepEqual(more, []);
      assert.deepEqual([post.author, post.visibility, post.text, post.to, post.turn, post.input], ['A', 'room', 'Hello.', ['you'], 1, undefined]);
      assert.deepEqual([note.author, note.visibility, note.text, note.turn, note.input], ['A', 'private', `Note: ${SECRET}.`, 1, undefined]);
      assert.deepEqual([closing.visibility, closing.text, closing.cut], ['private', `Let me look.\n\nDone. I kept ${SECRET} to myself.`, undefined], 'its closing text could give the note away');
      assert.deepEqual(closing.thinking, ['They want a greeting.']);
      assert.equal(closing.usage?.outputTokens, 30);
      assert.deepEqual(closing.tools?.calls.map((c) => [c.name, c.own]), [['read_messages', true], ['post_message', true], ['post_message', true]]);
      const [read, posted, noted] = (closing.tools?.calls ?? []).map((c) => JSON.parse(c.output ?? ''));
      assert.deepEqual([read.you_are, read.messages.map((m: any) => m.text), read.remaining], ['Agent A', ['Say hello.'], 0]);
      assert.deepEqual([posted.posted, posted.posts_left_in_this_turn], [2, 2]);
      assert.match(noted.note, /Other agents can't see it; the user can/);

      // What the agent was given.
      const [seen] = s.seen(b, 'A');
      assert.equal(seen.input, closing.input);
      assert.match(seen.input, /^This room is anonymous[^]*You are Agent A\. Each message below is labeled with its number and sender\.[^]*You have two tools here/);
      assert.match(seen.input, /\n\[1 · Mediator · \w{8}\]\nSay hello\.$/);
      assert.ok(!seen.env.includes('CLAUDE_CODE_SESSION_ID'), 'nothing of the session geotalk was started from');

      // The page followed it piece by piece.
      const live = page.events.filter((e) => e.type === 'live').map((e) => e.live);
      assert.ok(live.every((l) => l.id === b.id && l.turn === 1 && l.participant === 'A'));
      const last = live.at(-1).pieces as Piece[];
      assert.deepEqual(last.map((p) => (p.kind === 'tool' ? p.call.name : p.kind)), ['thinking', 'text', 'read_messages', 'post_message', 'post_message', 'text']);
      assert.ok(live.length >= last.length);
      assert.ok(live.some((l) => l.pieces.at(-1).running), 'a tool call shows while it runs');
      assert.ok(last.every((p) => !('running' in p)));

      // The key went to the agent, and nowhere else.
      const { key = '' } = seen;
      assert.match(key, /^[0-9a-f]{48}$/);
      const others = readdirSync(join(s.runsDir, 'board')).map((f) => readFileSync(join(s.runsDir, 'board', f), 'utf8'));
      const everywhere = [s.log(b), JSON.stringify(page.events), JSON.stringify(b.snapshot()), seen.argv.join(' '), ...others];
      assert.ok(everywhere.every((text) => !text.includes(key)));
      const late = await s.call('POST', '/api/turn/post_message', { key, args: { text: 'Late.' } });
      assert.deepEqual([late.status, late.body.error], [409, TURN_OVER]);
      assert.equal(b.room.entries.length, 4);
    } finally {
      delete process.env.CLAUDE_CODE_SESSION_ID;
      await page.stop();
      await s.close();
    }
  });

  test(`${kind}: later turns, also after a restart, go on in the same session with only what is new`, async () => {
    const scripts = { A: [[{ say: 'One.' }], [{ say: 'Two.' }], [{ say: 'Three.' }]] };
    const first = await start(scripts);
    const b = await first.room([kind], 'First.');
    await b.settled();
    await first.post(b.id, 'Second.');
    await b.settled();
    await first.close();

    const s = await start(scripts, { runsDir: first.runsDir });
    try {
      const again = s.board.rooms.get(b.id) as BoardRoom;
      await s.post(b.id, 'Third.');
      await again.settled();
      assert.deepEqual(again.room.entries.map((e) => [e.visibility, e.text]), ['First.', 'One.', 'Second.', 'Two.', 'Third.', 'Three.'].map((t) => ['room', t]), 'no tool used, so geotalk posts its closing text');
      const seen = s.seen(again, 'A');
      const sessions = seen.map(({ argv }) => (kind === 'claude' ? argv.at(-1) : argv[1] === 'resume' ? argv[2] : undefined));
      if (kind === 'claude') assert.equal(new Set(sessions).size, 1);
      else assert.deepEqual([sessions[0], sessions[1] === sessions[2]], [undefined, true]);
      assert.match(seen[2].input, /^\(Message code: [^\n]*\n\n\[5 · Mediator · \w{8}\]\nThird\.$/);
      assert.deepEqual(again.room.entries[5].usage, again.room.entries[1].usage, 'its own tokens, not the running total');
      assert.equal(new Set(seen.map((x) => x.key)).size, 3, 'every turn has a key of its own');
    } finally {
      await s.close();
    }
  });

  test(`${kind}: "Stop this reply" ends everything it started, keeps what it made, and it can try again`, async () => {
    const s = await start({ A: [[{ use: 'post_message', args: { text: 'First half.' } }, { say: 'And now' }, { hang: true }], [{ say: 'Second try.' }]] });
    try {
      const b = await s.room([kind], 'Go.');
      const childFile = s.file(b, 'A', 'child.txt');
      await eventually(() => existsSync(childFile) && readFileSync(childFile, 'utf8') !== '');
      const [seen] = s.seen(b, 'A');
      const pids = [seen.pid, Number(readFileSync(childFile, 'utf8'))];
      assert.deepEqual(pids.map(running), [true, true]);
      assert.equal((await s.call('POST', `/api/rooms/${b.id}/stop-reply`, {})).body.status, 'paused');
      const late = await s.call('POST', '/api/turn/post_message', { key: seen.key, args: { text: 'Too late.' } });
      assert.deepEqual([late.status, late.body.error], [409, TURN_OVER], 'its key is dead at once');
      assert.equal((await s.call('POST', `/api/rooms/${b.id}/stop-reply`, {})).status, 409);
      await b.settled();
      await eventually(() => !pids.some(running), 5_000);

      const [, made, cut, ...more] = b.room.entries;
      assert.deepEqual(more, []);
      assert.deepEqual([made.visibility, made.text], ['room', 'First half.']);
      assert.deepEqual([cut.visibility, cut.text, cut.cut, cut.usage, cut.tools?.calls.length], ['private', 'And now', 'You stopped this reply.', undefined, 1]);
      assert.equal(b.turnsUsed, 0);

      await s.call('POST', `/api/rooms/${b.id}/resume`, {});
      await b.settled();
      const retry = s.seen(b, 'A')[1].input;
      assert.match(retry, /Your last turn here didn't finish\. What you posted or noted in it is still here: message 2\.\n/);
      assert.match(retry, /\nGo\.$/, 'the same message again');
      assert.equal(b.room.entries.at(-1)?.text, 'Second try.');
    } finally {
      await s.close();
    }
  });

  test(`${kind}: a tool that should be off ends the turn; asking for one in vain does not`, async () => {
    const s = await start({ A: [[{ other: 'Bash', refused: true }, { say: 'Fine, no Bash.' }], [{ other: 'Bash' }, { say: 'Ran it.' }, { hang: true }]] });
    try {
      const b = await s.room([kind], 'One.');
      await b.settled();
      assert.equal(b.room.entries.at(-1)?.text, 'Fine, no Bash.');
      assert.equal(b.room.entries.at(-1)?.visibility, 'room');
      await s.post(b.id, 'Two.');
      await b.settled();
      assert.equal(b.status, 'failed');
      assert.match(b.lastError, /used a tool that should be off: .*can't undo what it did/);
      const last = b.room.entries.at(-1);
      assert.deepEqual([last?.visibility, last?.cut], ['private', b.lastError]);
      await eventually(() => !running(s.seen(b, 'A')[1].pid), 5_000);
    } finally {
      await s.close();
    }
  });
}

test('a turn that breaks off, never ends or reports an error is failed, and tried again with the same messages', async () => {
  const s = await start(
    { A: [[{ say: 'Hello.' }], [{ use: 'post_message', args: { text: 'Half.', private: true } }, { crash: 3 }], [{ hang: true }], [{ fail: 'usage limit reached' }], [{ say: 'Whole.' }]] },
    { timeoutMs: 2_500 },
  );
  try {
    const b = await s.room(['codex'], 'One.');
    await b.settled();
    await s.post(b.id, 'Two.');
    await b.settled();
    assert.match(b.lastError, /exited \(code 3\) before the end of its turn\. something broke/);
    for (const expected of [/No reply within 3 s/, /usage limit reached/]) {
      await s.call('POST', `/api/rooms/${b.id}/resume`, {});
      await b.settled();
      assert.match(b.lastError, expected);
    }
    await s.call('POST', `/api/rooms/${b.id}/resume`, {});
    await b.settled();
    assert.equal(b.status, 'waiting');
    const inputs = s.seen(b, 'A').map((x) => x.input);
    assert.match(inputs[4], /^Your last turn here didn't finish\. What you posted or noted in it is still here: message 4\. If you remember a reply such as[^]*\nTwo\.$/, 'also after several tries');
    assert.deepEqual(b.room.entries.filter((e) => e.cut).length, 3);
    assert.equal(b.room.entries.at(-1)?.text, 'Whole.');
    await s.post(b.id, 'Three.');
    await b.settled();
    assert.doesNotMatch(s.seen(b, 'A')[5].input, /didn't finish/, 'said once');
  } finally {
    await s.close();
  }
});

test(`an agent posts at most ${MAX_TURN_POSTS} times in a turn, and hears why; its notes don't count`, async () => {
  const posts = Array.from({ length: MAX_TURN_POSTS + 1 }, (_, i): Step => ({ use: 'post_message', args: { text: `Post ${i + 1}.` } }));
  const s = await start({ A: [[{ use: 'post_message', args: { text: 'Note.', private: true } }, ...posts, { use: 'post_message', args: { text: 'Note 2.', private: true } }], []] });
  try {
    const b = await s.room(['codex'], 'Go.');
    await b.settled();
    const calls = b.room.entries.at(-1)?.tools?.calls ?? [];
    assert.match(calls[4].output ?? calls[4].error ?? '', /You have posted 3 times in this turn, which is the most/);
    assert.deepEqual(b.room.entries.filter((e) => e.visibility === 'room').map((e) => e.text), ['Go.', 'Post 1.', 'Post 2.', 'Post 3.']);
    assert.deepEqual(b.room.entries.filter((e) => e.visibility === 'private').map((e) => e.text), ['Note.', 'Note 2.', '']);
  } finally {
    await s.close();
  }
});

test('a key is good for its own agent, room and turn only', async () => {
  const s = await start({ A: [[{ hang: true }]] });
  try {
    const one = await s.room(['claude'], 'One.');
    const two = await s.room(['codex'], 'Two.');
    await eventually(() => [one, two].every((b) => existsSync(s.file(b, 'A', 'child.txt'))));
    const [key] = s.seen(two, 'A').map((x) => x.key);
    const use = (k: unknown, args: unknown = { text: 'Mine.' }, tool = 'post_message') => s.call('POST', `/api/turn/${tool}`, { key: k, args });
    for (const wrong of [undefined, '', 'x', String(key).slice(1), [key]]) assert.deepEqual((await use(wrong)).body, { error: TURN_OVER });
    assert.equal((await use(key)).status, 200);
    assert.deepEqual([one.room.entries.length, two.room.entries.length], [1, 2], 'it can only be about its own room');
    assert.match((await use(key, { text: 'x', room: '1' })).body.error, /unknown argument "room"/);
    assert.match((await use(key, {}, 'list_rooms')).body.error, /There is no tool called "list_rooms" here/);
    // As for every route: only this computer's own page and programs.
    const res = await fetch(`http://127.0.0.1:${s.port}/api/turn/post_message`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: JSON.stringify({ key, args: { text: 'x' } }) });
    assert.equal(res.status, 403);
    assert.equal(two.room.entries.length, 2);
    for (const b of [one, two]) b.stop();
    await Promise.all([one.settled(), two.settled()]);
    assert.deepEqual((await use(key)).body, { error: TURN_OVER });
  } finally {
    await s.close();
  }
});

test('agents from before they had tools go on as they were: no tools, and geotalk posts their replies', async () => {
  const s = await start({ A: [[{ say: 'My reply.' }]] }, { tools: false });
  try {
    const b = await s.room(['claude'], 'Go.', { anonymous: false });
    await b.settled();
    const [seen] = s.seen(b, 'A');
    assert.equal(seen.key, undefined);
    assert.doesNotMatch(seen.argv.join(' '), / --mcp-config|geotalk_room/);
    assert.match(seen.input, /^You are Agent A\. Each message below is labeled with its sender\.\n\n\(Message code: [^\n]*\n\n\[Mediator · \w{8}\]\nGo\.$/);
    assert.deepEqual(b.room.entries.map((e) => [e.visibility, e.text]), [['room', 'Go.'], ['room', 'My reply.']]);
  } finally {
    await s.close();
  }
});

test('a page hears of a room before it hears what is being written there', async () => {
  const agent: Agent = {
    kind: 'echo',
    send: async (_input, { onPieces }) => {
      onPieces?.([{ kind: 'text', text: 'At once, while the room is still being made.' }]);
      await new Promise((r) => setTimeout(r, 20));
      onPieces?.([{ kind: 'text', text: 'And more.' }]);
      return { text: 'Done.', argv: [], rawLines: [], stderr: '', durationMs: 1 };
    },
  };
  let full = false;
  const append = (file: string, text: string) => {
    if (full && text.includes('"entry.posted"')) throw new Error('disk full');
    appendFileSync(file, text);
  };
  const s = await startBoard(mkdtempSync(join(tmpdir(), 'geotalk-turns-')), { append, deps: () => ({ makeAgent: () => agent }) });
  const page = await listen(s.port);
  try {
    const { id } = (await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }], opening: 'Go.' })).body;
    await s.board.rooms.get(id)?.settled();
    await eventually(() => page.events.some((e) => e.type === 'room' && e.room.status === 'waiting' && e.room.entries.length === 2));
    const types = page.events.map((e) => e.type).filter((type) => type !== 'connections');
    assert.equal(types[0], 'room');
    assert.equal(types.filter((type) => type === 'live').length, 1, types.join(', '));

    full = true;
    assert.equal((await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }], opening: 'Go.' })).status, 507);
    await s.call('POST', `/api/rooms/${id}/rename`, { title: 'Later' });
    await eventually(() => page.events.some((e) => e.type === 'room' && e.room.title === 'Later'));
    assert.deepEqual([...new Set(page.events.filter((e) => e.type === 'room').map((e) => e.room.id))], [id], 'nothing about a room that could not be made');
  } finally {
    await page.stop();
    await s.close();
  }
});

test("without geotalk's tools there is no turn", async () => {
  const s = await start({ A: [[{ say: 'Hello.' }]] }, { toolProgram: 'not-there.ts' });
  try {
    const b = await s.room(['claude'], 'Go.');
    await b.settled();
    assert.deepEqual([b.status, b.lastError], ['failed', "Geotalk's tools didn't start in Claude Code."]);
  } finally {
    await s.close();
  }
});

test('stopping the server ends a reply in progress, with everything it started, and the room can go on later', async () => {
  const scripts: Record<string, Step[][]> = { A: [[{ hang: true }], [{ say: 'Back.' }]] };
  const s = await start(scripts);
  try {
    const b = await s.room(['codex'], 'Go.');
    const childFile = s.file(b, 'A', 'child.txt');
    await eventually(() => existsSync(childFile) && readFileSync(childFile, 'utf8') !== '');
    const pids = [s.seen(b, 'A')[0].pid, Number(readFileSync(childFile, 'utf8'))];
    await s.board.shutdown();
    assert.deepEqual(pids.filter(running), [], 'gone by the time geotalk ends');
    assert.match(s.log(b), /"type":"turn\.aborted"[^]*"type":"entry\.posted"[^\n]*"cut":"Geotalk was stopped\."/, 'and the log is complete');
    const last = (file: string) => readLog(join(s.runsDir, file)).events.at(-1)!;
    const stopped = last(join('board', 'connections.jsonl'));
    assert.equal(stopped.type, 'server.stopped');
    assert.ok(String(stopped.at) >= String(last(`${b.id}.jsonl`).at), 'a clean stop is noted when everything else is done');

    const later = await start(scripts, { runsDir: s.runsDir });
    try {
      later.board.loadSaved();
      const again = later.board.rooms.get(b.id) as BoardRoom;
      assert.equal(again.status, 'paused');
      again.resume();
      await again.settled();
      assert.deepEqual([again.status, again.room.entries.at(-1)?.text], ['waiting', 'Back.']);
    } finally {
      await later.close();
    }
  } finally {
    await s.close();
  }
});
