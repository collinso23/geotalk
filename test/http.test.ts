// The routes, on a temporary port with a temporary runs folder. Agents are
// echo agents (no process, no tokens); Claude and Codex are listed as missing.

import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EchoAgent } from '../src/agents.ts';
import { PROJECT_ROOT, type AgentInfo } from '../src/config.ts';
import { Installer, type RunResult } from '../src/install.ts';
import { readLog } from '../src/log.ts';
import { startBoard } from './board-server.ts';

/** A raw request, for headers fetch won't let us set. */
function raw(port: number, headers: Record<string, string>, method = 'GET', path = '/api/state', body = ''): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const tempRuns = () => mkdtempSync(join(tmpdir(), 'geotalk-runs-'));

test('create a room, post as you, and read it back as a participant that joined', async () => {
  const s = await startBoard(tempRuns());
  try {
    const created = await s.call('POST', '/api/rooms', { title: 'Plan room', anonymous: false });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.deepEqual(created.body.participants.map((p: any) => p.id), ['you']);

    assert.equal((await s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'Plan: parser first.' })).status, 201);
    const joined = await s.call('POST', `/api/rooms/${id}/join`, { who: 'codex', via: 'app', id: 'codex', label: 'Codex app' });
    assert.equal(joined.status, 201);
    assert.equal(joined.body.label, 'Codex app');

    const first = await s.call('POST', `/api/rooms/${id}/read`, { as: 'codex' });
    assert.deepEqual(first.body.entries.map((e: any) => e.text), ['Plan: parser first.']);
    assert.deepEqual([first.body.from, first.body.to], [0, 1]);
    const second = await s.call('POST', `/api/rooms/${id}/read`, { as: 'codex' });
    assert.deepEqual(second.body.entries, []);

    const room = await s.call('GET', `/api/rooms/${id}`);
    assert.equal(room.body.participants.find((p: any) => p.id === 'codex').readUpTo, 1);
    const list = await s.call('GET', '/api/rooms');
    assert.deepEqual(list.body.map((r: any) => [r.id, r.title, r.readOnly]), [[id, 'Plan room', false]]);
  } finally {
    await s.close();
  }
});

test('the same request posts once, also after a restart and when the room would refuse it now', async (t) => {
  const runs = tempRuns();
  let s = await startBoard(runs);
  t.after(() => s.close());
  const id = (await s.call('POST', '/api/rooms', { opening: 'Hi' })).body.id;
  const other = (await s.call('POST', '/api/rooms', { opening: 'Hi' })).body.id;
  for (const who of ['claude', 'codex']) await s.call('POST', `/api/rooms/${id}/join`, { who, via: 'app' });
  const post = (body: object, room = id) => s.call('POST', `/api/rooms/${room}/post`, { as: 'you', request: 'request-1', ...body });
  const count = async () => (await s.call('GET', `/api/rooms/${id}`)).body.entries.length;

  const [first, twin] = await Promise.all([post({ text: 'Go ', to: ['A', 'B'] }), post({ text: 'Go ', to: ['A', 'B'] })]);
  assert.deepEqual([first.status, first.body], [twin.status, twin.body]);
  assert.equal(await count(), 2);
  for (const body of [{ text: 'Stop', to: ['A', 'B'] }, { text: 'Go', to: ['A'] }, { text: 'Go' }, { text: 'Go', to: ['A', 'B'], visibility: 'private' }]) {
    const r = await post(body);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /already posted as message 2/);
  }
  assert.equal((await post({ text: 'Go' }, other)).status, 201, 'another room');
  assert.equal((await post({ text: 'Go', as: 'A' })).status, 201, 'another author');
  const read = await s.call('POST', `/api/rooms/${id}/read`, { as: 'B' });
  assert.doesNotMatch(JSON.stringify(read.body), /request/, 'it is for the page only');

  await s.close();
  s = await startBoard(runs);
  assert.deepEqual((await post({ text: 'Go', to: ['B', 'A'] })).body, first.body);
  await s.call('POST', `/api/rooms/${id}/remove`, { participant: 'A' });
  await s.call('POST', `/api/rooms/${id}/stop`, {});
  assert.equal((await post({ text: 'Go', to: ['A', 'B'] })).status, 201, 'it is in the room, though it would be refused now');
  assert.equal((await post({ text: 'Go', request: 'request-2' })).status, 409);
  assert.equal(await count(), 4, 'with the notice about the removal');
});

test('private posts reach only their author and you', async () => {
  const s = await startBoard(tempRuns());
  try {
    const id = (await s.call('POST', '/api/rooms', { anonymous: false })).body.id;
    await s.call('POST', `/api/rooms/${id}/join`, { who: 'codex', via: 'app', id: 'codex', label: 'Codex' });
    await s.call('POST', `/api/rooms/${id}/join`, { who: 'claude', via: 'app', id: 'claude', label: 'Claude' });
    await s.call('POST', `/api/rooms/${id}/post`, { as: 'codex', text: 'scratch', visibility: 'private' });
    await s.call('POST', `/api/rooms/${id}/post`, { as: 'codex', text: 'shared' });
    assert.deepEqual((await s.call('POST', `/api/rooms/${id}/read`, { as: 'claude' })).body.entries.map((e: any) => e.text), ['shared']);
    assert.deepEqual((await s.call('POST', `/api/rooms/${id}/read`, { as: 'you' })).body.entries.map((e: any) => e.text), ['scratch', 'shared']);
    assert.equal((await s.call('POST', `/api/rooms/${id}/post`, { as: 'codex', text: 'x', visibility: 'secret' })).status, 400);
    assert.equal((await s.call('POST', `/api/rooms/${id}/read`, { as: 'nobody' })).status, 404);
    assert.equal((await s.call('POST', `/api/rooms/${id}/read`, {})).status, 400);
  } finally {
    await s.close();
  }
});

test('a room with two echo agents runs to its turn limit', async () => {
  const s = await startBoard(tempRuns());
  try {
    const created = await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }, { kind: 'echo' }], turnLimit: 2, opening: 'Say hi' });
    assert.equal(created.status, 201);
    const id = created.body.id;
    let room = created.body;
    for (let i = 0; i < 100 && room.status !== 'finished'; i++) {
      await new Promise((r) => setTimeout(r, 10));
      room = (await s.call('GET', `/api/rooms/${id}`)).body;
    }
    assert.equal(room.status, 'finished');
    assert.deepEqual(room.entries.map((e: any) => e.author), ['you', 'A', 'B']);
    assert.equal(room.title, 'Say hi');
    assert.equal((await s.call('POST', `/api/rooms/${id}/read`, { as: 'A' })).status, 409, 'geotalk reads for its agents');
    assert.equal((await s.call('POST', '/api/rooms', { agents: [{ kind: 'claude' }] })).status, 400, 'Claude is not installed here');
  } finally {
    await s.close();
  }
});

test('an older-format log is listed read-only and refuses changes', async () => {
  const runs = tempRuns();
  copyFileSync(join(PROJECT_ROOT, 'test', 'fixtures', 'format1-conversation.jsonl'), join(runs, 'old.jsonl'));
  const s = await startBoard(runs);
  try {
    const list = (await s.call('GET', '/api/rooms')).body;
    assert.deepEqual(list.map((r: any) => [r.id, r.readOnly, r.format]), [['old', true, 1]]);
    const view = (await s.call('GET', '/api/rooms/old')).body;
    assert.equal(view.entries.length, 6);
    const post = await s.call('POST', '/api/rooms/old/post', { as: 'you', text: 'hello?' });
    assert.equal(post.status, 409);
    assert.match(post.body.error, /older format/);
  } finally {
    await s.close();
  }
});

test('requests for another host, or from another site, are refused', async () => {
  const s = await startBoard(tempRuns());
  try {
    assert.equal(await raw(s.port, { Host: `127.0.0.1:${s.port}` }), 200);
    assert.equal(await raw(s.port, { Host: `evil.example:${s.port}` }), 403);
    const json = { Host: `127.0.0.1:${s.port}`, 'Content-Type': 'application/json' };
    assert.equal(await raw(s.port, { ...json, Origin: 'http://evil.example' }, 'POST', '/api/rooms', '{}'), 403);
    assert.equal(await raw(s.port, { Host: `127.0.0.1:${s.port}`, 'Content-Type': 'text/plain' }, 'POST', '/api/rooms', '{}'), 415);
    assert.equal(await raw(s.port, { Host: `127.0.0.1:${s.port}` }, 'GET', '/'), 503, 'page not built: a notice, not an error');
    const policy = (await fetch(`http://127.0.0.1:${s.port}/`)).headers.get('content-security-policy') ?? '';
    for (const rule of ["script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'"]) assert.ok(policy.includes(rule), rule);
  } finally {
    await s.close();
  }
});

test('a restarted board lists the same rooms', async () => {
  const runs = tempRuns();
  const a = await startBoard(runs);
  const id = (await a.call('POST', '/api/rooms', { title: 'Keep me' })).body.id;
  await a.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'still here' });
  await a.close();

  const b = await startBoard(runs);
  try {
    const room = (await b.call('GET', `/api/rooms/${id}`)).body;
    assert.equal(room.title, 'Keep me');
    assert.equal(room.restored, true);
    assert.deepEqual(room.entries.map((e: any) => e.text), ['still here']);
  } finally {
    await b.close();
  }
});

test('a clean stop cuts off replies but leaves their rooms paused, to resume after a restart', async () => {
  const runs = tempRuns();
  let s = await startBoard(runs, { replyMs: 60_000 });
  try {
    const create = async (more: object) => (await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }, { kind: 'echo' }], turnLimit: 2, ...more })).body.id;
    const [replying, pausing, ended, waiting] = [await create({ opening: 'Go' }), await create({ opening: 'Go' }), await create({ opening: 'Go' }), await create({})];
    await s.call('POST', `/api/rooms/${pausing}/pause`, {});
    await s.call('POST', `/api/rooms/${ended}/stop`, {});
    const get = async (id: string) => (await s.call('GET', `/api/rooms/${id}`)).body;
    const statuses = async () => [(await get(replying)).status, (await get(pausing)).status, (await get(ended)).status, (await get(waiting)).status];
    assert.deepEqual(await statuses(), ['running', 'pausing', 'stopped', 'waiting']);

    await s.close();
    for (const id of [replying, pausing]) {
      const turns = readLog(join(runs, `${id}.jsonl`)).events.map((e) => e.type).filter((type) => type.startsWith('turn.'));
      assert.deepEqual(turns, ['turn.started', 'turn.aborted'], 'the reply is cut off, and no other turn starts');
    }

    s = await startBoard(runs);
    assert.deepEqual(await statuses(), ['paused', 'paused', 'stopped', 'waiting'], 'only the room you stopped has ended');
    for (const id of [replying, pausing]) {
      assert.match((await get(id)).statusReason, /server stopped/);
      assert.equal((await s.call('POST', `/api/rooms/${id}/resume`, {})).status, 200);
      let room = await get(id);
      for (let i = 0; i < 100 && room.status !== 'finished'; i++) {
        await new Promise((r) => setTimeout(r, 10));
        room = await get(id);
      }
      assert.equal(room.status, 'finished');
      const of = (visibility: string) => room.entries.filter((e: any) => e.visibility === visibility);
      assert.deepEqual(of('room').map((e: any) => e.author), ['you', 'A', 'B'], 'the agent that was cut off replies first');
      assert.deepEqual(of('private').map((e: any) => [e.author, e.cut]), [['A', 'Geotalk was stopped.']], 'what was cut off is kept for you');
    }
  } finally {
    await s.close();
  }
});

test('reading through the route gives each participant its own view', async () => {
  const s = await startBoard(tempRuns());
  try {
    const created = await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo', brief: 'Keep it short.' }], turnLimit: 1, opening: 'Hi', anonymous: false });
    const id = created.body.id;
    let room = created.body;
    for (let i = 0; i < 100 && room.status !== 'finished'; i++) {
      await new Promise((r) => setTimeout(r, 10));
      room = (await s.call('GET', `/api/rooms/${id}`)).body;
    }
    assert.equal(room.status, 'finished');

    assert.equal((await s.call('POST', `/api/rooms/${id}/join`, { who: 'codex', via: 'app', id: 'app', label: 'Codex app' })).body.view, 'conversation');
    assert.equal((await s.call('POST', `/api/rooms/${id}/join`, { who: 'claude', via: 'app', id: 'judge', label: 'Judge', view: 'full' })).body.view, 'full');
    assert.equal((await s.call('POST', `/api/rooms/${id}/join`, { agent: { kind: 'echo' }, view: 'full' })).status, 400, 'agents geotalk runs have no view');
    assert.equal((await s.call('POST', `/api/rooms/${id}/join`, { who: 'codex', via: 'app', label: 'Odd', view: 'all' })).status, 400);

    const plain = (await s.call('POST', `/api/rooms/${id}/read`, { as: 'app' })).body.entries;
    assert.deepEqual(plain.map((e: any) => [e.label, e.text]), [['Mediator', 'Hi'], ['Agent A', plain[1].text]]);
    for (const e of plain) assert.deepEqual(Object.keys(e).sort(), ['at', 'author', 'label', 'seq', 'text', 'visibility']);

    const full = (await s.call('POST', `/api/rooms/${id}/read`, { as: 'judge' })).body.entries;
    assert.match(full[1].input, /Keep it short\./, 'the full view includes the exact input, brief and all');
    assert.equal(full[1].label, 'Agent A');
  } finally {
    await s.close();
  }
});

test('the "more" route runs N more turns from where the room is', async () => {
  const s = await startBoard(tempRuns());
  try {
    const id = (await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }, { kind: 'echo' }], turnLimit: 2, opening: 'Go' })).body.id;
    const until = async (turns: number) => {
      let room: any;
      for (let i = 0; i < 100; i++) {
        room = (await s.call('GET', `/api/rooms/${id}`)).body;
        if (room.status === 'finished' && room.turnsUsed === turns) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      return room;
    };
    assert.equal((await until(2)).status, 'finished');
    const more = await s.call('POST', `/api/rooms/${id}/more`, { turns: 3 });
    assert.equal(more.status, 200);
    assert.equal(more.body.settings.turnLimit, 5);
    const room = await until(5);
    assert.deepEqual([room.status, room.turnsUsed], ['finished', 5]);
    assert.equal((await s.call('POST', `/api/rooms/${id}/more`, { turns: 0 })).status, 400);
    assert.equal((await s.call('POST', `/api/rooms/${id}/more`, {})).status, 400);
  } finally {
    await s.close();
  }
});

// ---- board tools and connections ---------------------------------------------------

test('the tool routes keep the Host and Origin checks', async () => {
  const s = await startBoard(tempRuns());
  try {
    const good = { Host: `127.0.0.1:${s.port}`, 'Content-Type': 'application/json' };
    const body = JSON.stringify({ as: 'codex', args: {}, on: false, scope: 'user', connection: 'conn-12345' });
    for (const path of ['/api/tools/list_rooms', '/api/connections/hello', '/api/connections/bye', '/api/connections/codex/access', '/api/connections/codex/preview', '/api/connections/codex/connect', '/api/connections/codex/disconnect']) {
      assert.equal(await raw(s.port, { ...good, Host: 'evil.example' }, 'POST', path, body), 403, `${path} other host`);
      assert.equal(await raw(s.port, { ...good, Origin: 'https://evil.example' }, 'POST', path, body), 403, `${path} other site`);
      assert.notEqual(await raw(s.port, { Host: good.Host, 'Content-Type': 'text/plain' }, 'POST', path, body), 200, `${path} not JSON`);
    }
    assert.equal(await raw(s.port, { Host: 'evil.example' }, 'GET', '/api/connections'), 403);
    assert.deepEqual((await s.call('GET', '/api/connections')).body.apps.map((a: any) => [a.app, a.on, a.open.length]), [['claude', true, 0], ['codex', true, 0]]);
  } finally {
    await s.close();
  }
});

test('tools over the route: joining, the switch, and the log, across a restart', async () => {
  const runs = tempRuns();
  let s = await startBoard(runs);
  try {
    const id = (await s.call('POST', '/api/rooms', { title: 'Tools', anonymous: false })).body.id;
    await s.call('POST', '/api/connections/hello', { connection: 'conn-12345', as: 'codex', client: 'Codex 0.180' });
    const tool = (name: string, args: unknown, as = 'codex') => s.call('POST', `/api/tools/${name}`, { as, connection: 'conn-12345', args });
    assert.equal((await tool('post_message', { room: id, text: 'Hi' })).body.you_are, 'Codex app');
    assert.equal((await tool('post_message', { room: id, text: 'Hi' }, 'you')).status, 400, 'the tools never act as you');
    assert.equal((await tool('post_message', { room: id })).status, 400);
    assert.equal((await tool('read_messages', { room: 'nope' })).status, 404);
    const app = async () => (await s.call('GET', '/api/connections')).body.apps.find((a: any) => a.app === 'codex');
    const nameless = await s.call('POST', '/api/tools/list_rooms', { as: 'codex', args: {} });
    assert.equal(nameless.status, 400);
    assert.match(nameless.body.error, /which session it comes from/);
    assert.equal((await s.call('POST', '/api/tools/list_rooms', { as: 'codex', connection: 'conn-12345', session: 'not an id', args: {} })).status, 400);
    assert.deepEqual([(await app()).rooms, (await app()).open[0].client], [[{ id, number: 1, title: 'Tools' }], 'Codex 0.180']);

    assert.equal((await s.call('POST', '/api/connections/codex/access', { on: 'no' })).status, 400);
    await s.call('POST', '/api/connections/codex/access', { on: false });
    const refused = await tool('list_rooms', {});
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /switched geotalk off for the Codex app/);

    assert.equal((await s.call('POST', `/api/rooms/${id}/app-limit`, { limit: 5 })).body.settings.appPostLimit, 5);
    await s.close();
    s = await startBoard(runs);
    assert.equal((await app()).on, false, 'the switch survives a restart');
    assert.deepEqual((await s.call('GET', '/api/rooms')).body.map((r: any) => r.id), [id], 'the connections log is not taken for a room');
    assert.equal((await s.call('GET', `/api/rooms/${id}`)).body.settings.appPostLimit, 5);
  } finally {
    await s.close();
  }
});

test('a new room is anonymous unless you say otherwise, and then takes no names typed by hand and no full view', async () => {
  const runs = tempRuns();
  let s = await startBoard(runs);
  try {
    const { id, settings } = (await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }] })).body;
    assert.equal(settings.anonymous, true);
    assert.equal((await s.call('POST', '/api/rooms', { anonymous: 'no' })).status, 400);
    assert.equal((await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo', label: 'Claude' }] })).status, 400);
    const join = (body: object) => s.call('POST', `/api/rooms/${id}/join`, body);
    const guest = { who: 'codex', via: 'app' };
    for (const body of [{ ...guest, label: 'Codex' }, { ...guest, id: 'codex' }, { ...guest, view: 'full' }, { agent: { kind: 'echo' }, label: 'Claude' }, { agent: { kind: 'echo' }, parent: 'A', label: 'Claude' }]) {
      const refused = await join(body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.match(refused.body.error, /anonymous/);
    }
    const joined = (await join(guest)).body;
    assert.deepEqual([joined.id, joined.label], ['B', 'Agent B']);
    assert.equal((await join({ agent: { kind: 'echo' } })).body.label, 'Agent C');
    assert.equal((await join({ agent: { kind: 'echo' }, parent: 'A' })).body.label, 'Agent A › sub');
    const open = (await s.call('POST', '/api/rooms', { anonymous: false })).body;
    await s.close();
    s = await startBoard(runs);
    assert.equal((await s.call('GET', `/api/rooms/${id}`)).body.settings.anonymous, true, 'kept in the log');
    assert.equal((await s.call('GET', `/api/rooms/${open.id}`)).body.settings.anonymous, false);
  } finally {
    await s.close();
  }
});

test('rooms are numbered in the order they were made, and a number is never used again', async () => {
  const runs = tempRuns();
  let s = await startBoard(runs);
  const made: string[] = [];
  const make = async (title: string) => {
    const { body } = await s.call('POST', '/api/rooms', { title });
    made.push(body.id);
    await new Promise((r) => setTimeout(r, 5)); // the order goes by the time they were made
    return body.number;
  };
  const numbers = async () => Object.fromEntries((await s.call('GET', '/api/rooms')).body.map((r: any) => [r.title, r.number]));
  try {
    assert.deepEqual([await make('one'), await make('two'), await make('three')], [1, 2, 3]);
    await s.close();

    // As if these rooms were from before numbers: the log of numbers isn't there, and an older log is.
    rmSync(join(runs, 'board', 'rooms.jsonl'));
    copyFileSync(join(PROJECT_ROOT, 'test', 'fixtures', 'format1-conversation.jsonl'), join(runs, 'old.jsonl'));
    const before = made.map((id) => readFileSync(join(runs, `${id}.jsonl`), 'utf8'));
    s = await startBoard(runs);
    const { one, two, three, ...rest } = await numbers();
    assert.deepEqual([Object.values(rest), one, two, three], [[1], 2, 3, 4], 'oldest first, read-only logs included');
    assert.equal((await s.call('GET', '/api/rooms/old')).body.number, 1);
    assert.deepEqual(made.map((id) => readFileSync(join(runs, `${id}.jsonl`), 'utf8')), before, "no room's own log is touched");
    await s.close();

    rmSync(join(runs, `${made[2]}.jsonl`));
    s = await startBoard(runs);
    assert.equal(await make('four'), 5, "a deleted room's number stays used");
    await s.close();
    s = await startBoard(runs);
    assert.deepEqual([(await numbers()).two, (await numbers()).four], [3, 5]);
  } finally {
    await s.close();
  }
});

test('a renamed room keeps its name and number after a restart; the tools take the number', async () => {
  const runs = tempRuns();
  copyFileSync(join(PROJECT_ROOT, 'test', 'fixtures', 'format1-conversation.jsonl'), join(runs, 'old.jsonl'));
  let s = await startBoard(runs);
  try {
    const { id, number } = (await s.call('POST', '/api/rooms', {})).body;
    assert.equal(number, 2);
    const rename = (title: unknown, room = id) => s.call('POST', `/api/rooms/${room}/rename`, { title });
    const done = await rename('  Parser plan ');
    assert.deepEqual([done.status, done.body.title, done.body.number], [200, 'Parser plan', 2]);
    await s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'Not the title' });
    for (const bad of ['', 'two\nlines', 'x'.repeat(101), undefined]) assert.equal((await rename(bad)).status, 400);
    assert.equal((await rename('x', 'old')).status, 409, 'an older log is read-only');
    await s.call('POST', `/api/rooms/${id}/stop`, {});
    assert.equal((await rename('Parser plan, done')).status, 200, 'a stopped room can be renamed');
    await s.close();
    s = await startBoard(runs);
    const room = (await s.call('GET', `/api/rooms/${id}`)).body;
    assert.deepEqual([room.title, room.number, room.status], ['Parser plan, done', 2, 'stopped']);

    const open = (await s.call('POST', '/api/rooms', { title: 'Open' })).body;
    const tool = (name: string, args: unknown) => s.call('POST', `/api/tools/${name}`, { as: 'codex', connection: 'conn-12345', args });
    assert.equal((await tool('list_rooms', {})).body.rooms[0].room, '3');
    for (const asked of [3, '3', open.id]) assert.equal((await tool('read_messages', { room: asked })).body.room, '3');
    assert.match((await tool('read_messages', { room: 1 })).body.error, /older format/);
    for (const asked of [9, '03', ' 3', '3.0', 'three']) assert.equal((await tool('read_messages', { room: asked })).status, 404, `${asked}`);
    const logged = readFileSync(join(runs, 'board', 'connections.jsonl'), 'utf8').split('\n').filter((l) => l.includes('read_messages')).map((l) => JSON.parse(l).room);
    assert.deepEqual(logged.slice(0, 4), [open.id, open.id, open.id, 'old'], 'the log has the long ids');
  } finally {
    await s.close();
  }
});

test('you can add a connected session to a room, and the page can tell which one it is', async () => {
  const s = await startBoard(tempRuns());
  try {
    const make = async (body: object) => (await s.call('POST', '/api/rooms', body)).body.id;
    const [one, two] = [await make({}), await make({ opening: 'Hello' })];
    const caller = { as: 'claude', connection: 'conn-12345', session: 'session-abc' };
    const tool = (name: string, args: unknown = {}, more = {}) => s.call('POST', `/api/tools/${name}`, { ...caller, args, ...more });
    const session = async () => (await s.call('GET', '/api/connections')).body.apps[0].sessions[0];
    const add = (id: string, link = 'session-abc') => s.call('POST', `/api/rooms/${id}/join`, { session: link });
    await s.call('POST', '/api/connections/hello', { ...caller, sessions: ['session-abc'] });
    assert.equal((await add(two)).status, 409, 'it has not used geotalk yet');
    await tool('read_messages', { room: 1 });
    const first = await session();
    assert.deepEqual(first.places, [{ id: one, number: 1, label: 'Temp 1' }]);
    assert.deepEqual((await s.call('GET', '/api/connections')).body.apps[0].rooms, [], 'it has only looked in');
    const seated = await add(one);
    assert.deepEqual([seated.status, seated.body.label, seated.body.temp], [201, 'Agent A', undefined], 'adding one that looked in gives it a lasting name');
    assert.match((await tool('read_messages', { room: 1 })).body.your_place, /The Mediator has added you to this room/);
    assert.deepEqual([first.connected, Date.now() - Date.parse(first.lastUsedAt) < 60_000], [true, true]);

    const waiting = tool('wait_for_messages', {}, { holdMs: 5_000 });
    while (!(await session()).listening) await new Promise((r) => setTimeout(r, 5));
    const added = await add(two);
    assert.deepEqual([added.status, added.body.label, added.body.who], [201, 'Agent A', 'claude']);
    const heard = (await waiting).body;
    assert.deepEqual([heard.room, heard.messages[0].text], ['2', 'Hello']);
    assert.deepEqual((await session()).places.map((p: any) => p.number), [2, 1], 'its latest room first');
    assert.match((await add(two)).body.error, /already in this room/);
    assert.match((await add(one, 'someone-else')).body.error, /isn't connected/);
    assert.equal((await tool('read_messages', { room: 2 }, { session: undefined, connection: 'conn-99999' })).body.you_are, 'Temp 1');

    // Asking for a place in use: refused as always, and only you see that someone asked.
    const asked = await tool('read_messages', { room: 2, as: 'Agent A' }, { session: undefined, connection: 'conn-99999' });
    assert.equal(asked.status, 409);
    assert.match(asked.body.error, /^Geotalk has just started/, 'you see it in the first minute too');
    const people = (await s.call('GET', `/api/rooms/${two}`)).body.participants;
    assert.deepEqual(people.map((p: any) => p.askedFor?.who ?? null), [null, 'claude', null]);

    await s.call('POST', '/api/connections/bye', { connection: 'conn-12345' });
    const closed = (await s.call('GET', '/api/connections')).body.apps[0].sessions.find((x: any) => x.link === 'session-abc');
    assert.deepEqual([closed.connected, closed.places.length, typeof closed.lastUsedAt], [false, 2, 'string'], 'a closed session is still known by its places');
  } finally {
    await s.close();
  }
});

test('the log has the real reason a place was refused, and the agent does not; starts and stops are logged too', async () => {
  const runs = tempRuns();
  let ahead = 0;
  const now = () => Date.now() + ahead;
  let s = await startBoard(runs, { now });
  const lines = () => readFileSync(join(runs, 'board', 'connections.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  try {
    await s.call('POST', '/api/rooms', {});
    const as = (app: string, session: string, args: object = {}) => s.call('POST', '/api/tools/read_messages', { as: app, connection: `conn-${session}`, session, args: { room: 1, ...args } });
    const post = (app: string, session: string) => s.call('POST', '/api/tools/post_message', { as: app, connection: `conn-${session}`, session, args: { room: 1, text: 'Hi' } });
    await post('claude', 'session-1'); // Agent A
    await post('codex', 'session-2'); // Agent B
    await as('codex', 'session-4'); // Temp 3
    const early = await as('claude', 'session-3', { as: 'Agent A' });
    assert.match(early.body.error, /^Geotalk has just started\. Ask again in \d+ seconds\.$/);
    ahead = 60_000;
    await as('claude', 'session-1');
    for (const name of ['Agent A', 'Agent B', 'Agent Q', 'Mediator', 'Temp 3']) {
      assert.deepEqual((await as('claude', 'session-3', { as: name })).body, { error: "You can't take that place." });
    }
    const refused = lines().filter((l) => l.type === 'tool.refused');
    assert.deepEqual(refused.map((l) => [l.asked, l.why]), [
      ['Agent A', 'geotalk had just started'],
      ['Agent A', 'its session is still open'],
      ['Agent B', 'it belongs to another app'],
      ['Agent Q', 'nobody has that name'],
      ['Mediator', "not an app session's place"],
      ['Temp 3', 'it belongs to another app'],
    ]);
    assert.equal(refused[1].reason, "You can't take that place.");
    await s.close();
    s = await startBoard(runs, { now });
    const runsSeen = lines().filter((l) => l.type.startsWith('server.'));
    assert.deepEqual(runsSeen.map((l) => l.type), ['server.started', 'server.stopped', 'server.started']);
    assert.deepEqual([runsSeen[0].run === runsSeen[1].run, runsSeen[1].run === runsSeen[2].run], [true, false]);
  } finally {
    await s.close();
  }
});

test('a page hears which sessions are open as soon as it connects', async () => {
  const s = await startBoard(tempRuns());
  const stop = new AbortController();
  try {
    await s.call('POST', '/api/connections/hello', { as: 'codex', connection: 'conn-12345', client: 'Codex 1' });
    const res = await fetch(`http://127.0.0.1:${s.port}/api/events`, { signal: stop.signal });
    let seen = '';
    for await (const chunk of res.body!) {
      seen += Buffer.from(chunk).toString();
      if (seen.includes('"type":"connections"')) break;
    }
    assert.match(seen, /"client":"Codex 1"/);
  } finally {
    stop.abort();
    await s.close();
  }
});

test('sharing a note and stopping a reply over the routes', async () => {
  const s = await startBoard(tempRuns(), { deps: () => ({ describeAgent: () => ({ tools: ['post_message', 'read_messages'] }), makeAgent: () => new EchoAgent(60_000) }) });
  try {
    const { id } = (await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo' }] })).body;
    await s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'Go' });
    const stopped = await s.call('POST', `/api/rooms/${id}/stop-reply`, {});
    assert.deepEqual([stopped.status, stopped.body.status], [200, 'paused']);
    assert.equal((await s.call('POST', `/api/rooms/${id}/stop-reply`, {})).status, 409);
    const b = s.board.rooms.get(id)!;
    await b.settled();
    const note = b.room.post('A', 'One. Two. Three.', { visibility: 'private', observed: 'stream' });
    const shared = await s.call('POST', `/api/rooms/${id}/share`, { entry: note.seq, text: 'Two.' });
    assert.deepEqual([shared.status, shared.body.author, shared.body.text, shared.body.shares.what], [201, 'you', 'Two.', "part of Agent A's note"]);
    const again = async () => (await s.call('POST', `/api/rooms/${id}/share`, { entry: note.seq, text: 'One.', request: 'r1' })).body.seq;
    assert.equal(await again(), await again(), 'sent twice with one id, it is there once');
    const wrong = await s.call('POST', `/api/rooms/${id}/share`, { entry: note.seq, text: 'Four.' });
    assert.deepEqual([wrong.status, wrong.body.error], [400, "That text isn't in the note. Choose a part exactly as it is written there."]);
    assert.equal((await s.call('POST', `/api/rooms/${id}/share`, { entry: String(note.seq), text: 'Two.' })).status, 404);
  } finally {
    await s.close();
  }
});

test('an agent or model that may not run is refused with its reason, and open pages hear of a change', async () => {
  const agentInfo: AgentInfo[] = [
    { kind: 'claude', label: 'Claude Code', path: 'x', version: '1', available: false, problem: "Claude Code 1 didn't pass.", models: [] },
    { kind: 'codex', label: 'Codex', path: 'x', version: '1', available: true, models: [{ id: 'good', label: 'Good' }, { id: 'bad', label: 'Bad', problem: "Bad didn't pass." }] },
  ];
  const s = await startBoard(tempRuns(), { deps: () => ({ agentInfo }) });
  const stop = new AbortController();
  try {
    const add = (agent: object) => s.call('POST', '/api/rooms', { agents: [agent] });
    assert.deepEqual((await add({ kind: 'claude' })).body, { error: "Agent 1: Claude Code 1 didn't pass." });
    assert.deepEqual((await add({ kind: 'codex', model: 'bad' })).body, { error: "Agent 1: Bad didn't pass." });
    assert.equal((await add({ kind: 'codex', model: 'good' })).status, 201);
    const res = await fetch(`http://127.0.0.1:${s.port}/api/events`, { signal: stop.signal });
    agentInfo[0].available = true;
    let seen = '';
    for await (const chunk of res.body!) {
      if (!seen) s.board.agentsChanged(); // once the page is connected
      seen += Buffer.from(chunk).toString();
      if (seen.includes('"type":"agents"')) break;
    }
    assert.match(seen, /"type":"agents","agents":\[\{"kind":"claude","label":"Claude Code","path":"x","version":"1","available":true/);
  } finally {
    stop.abort();
    await s.close();
  }
});

test('Connect over the route: preview changes nothing, and a board without an installer refuses', async () => {
  const runs = tempRuns();
  const ran: string[][] = [];
  const run = async (_exe: string, args: string[]): Promise<RunResult> => (ran.push(args), { code: 1, stdout: '', stderr: 'locked' });
  const installer = new Installer({ paths: { claude: 'claude', codex: null }, port: 4317, node: 'node', script: 'mcp.ts', claudeFile: join(runs, 'none.json'), codexFile: join(runs, 'none.toml'), run });
  const s = await startBoard(runs, { installer, testBoard: true }); // Connect works the same on the test board
  try {
    const p = await s.call('POST', '/api/connections/claude/preview', { action: 'connect', scope: 'user' });
    assert.equal((await s.call('GET', '/api/state')).body.testBoard, true);
    assert.match(p.body.commands[0], /mcp add --scope user geotalk/);
    assert.deepEqual(ran, []);
    const failed = await s.call('POST', '/api/connections/claude/connect', { scope: 'user' });
    assert.deepEqual([failed.status, failed.body.error], [409, 'Claude Code refused the change: locked']);
    assert.equal((await s.call('POST', '/api/connections/claude/connect', { scope: 'local', folder: 'x' })).status, 400);
    assert.deepEqual((await s.call('GET', '/api/connections')).body.setup.map((x: any) => [x.app, x.available, x.places.length]), [['claude', true, 0], ['codex', false, 0]]);
  } finally {
    await s.close();
  }
  const plain = await startBoard(tempRuns());
  try {
    for (const action of ['preview', 'connect', 'disconnect']) {
      assert.equal((await plain.call('POST', `/api/connections/claude/${action}`, { scope: 'user' })).status, 409, action);
    }
    assert.deepEqual((await plain.call('GET', '/api/connections')).body.setup, []);
  } finally {
    await plain.close();
  }
});

test('the switch for file changes over the route, and refused calls in the log', async () => {
  const runs = tempRuns();
  const s = await startBoard(runs);
  try {
    const id = (await s.call('POST', '/api/rooms', { title: 'Changes', anonymous: false })).body.id;
    const set = (body: object) => s.call('POST', `/api/rooms/${id}/approve-changes`, body);
    assert.equal((await set({})).status, 400);
    assert.equal((await set({ on: 'yes' })).status, 400);
    const on = await set({ on: true });
    assert.deepEqual([on.status, on.body.settings.approveChanges, on.body.entries.at(-1).notice], [200, true, true]);

    const tool = (name: string, args: unknown, more: object = {}) => s.call('POST', `/api/tools/${name}`, { as: 'codex', connection: 'conn-12345', session: 'sess-12345', args, ...more });
    await s.call('POST', `/api/rooms/${id}/app-limit`, { limit: 1 });
    assert.equal((await tool('post_message', { room: id, text: 'Fine' })).status, 200);
    assert.equal((await tool('post_message', { room: id, text: 'Words nobody else sees' })).status, 409);
    assert.equal((await tool('read_messages', { room: 'nope' })).status, 404);
    assert.equal((await tool('wait_for_messages', {}, { holdMs: 10 })).body.messages[0].notice, true, 'the notice still waits for it');
    assert.equal((await tool('wait_for_messages', {}, { holdMs: 10 })).body.status, 'waiting');
    const text = readFileSync(join(runs, 'board', 'connections.jsonl'), 'utf8');
    const lines = text.trim().split('\n').map((l) => JSON.parse(l));
    const refused = lines.filter((l) => l.type === 'tool.refused');
    assert.deepEqual(refused.map(({ at: _at, ...l }) => l), [
      { type: 'tool.refused', app: 'codex', tool: 'post_message', room: id, reason: refused[0].reason, connection: 'conn-12345', session: 'sess-12345' },
      { type: 'tool.refused', app: 'codex', tool: 'read_messages', room: 'nope', reason: refused[1].reason, connection: 'conn-12345', session: 'sess-12345' },
    ]);
    assert.match(refused[0].reason, /app post limit is reached: 1 posts/);
    assert.equal(lines[lines.indexOf(refused[0]) - 1].type, 'tool.called');
    assert.doesNotMatch(text, /Words nobody/);

    const who = (await s.call('GET', `/api/rooms/${id}`)).body.participants[1].id;
    const removed = await s.call('POST', `/api/rooms/${id}/remove`, { participant: who });
    assert.deepEqual([removed.status, Boolean(removed.body.participants[1].removed)], [200, true]);
    assert.deepEqual((await s.call('GET', '/api/connections')).body.apps.find((a: any) => a.app === 'codex').rooms, []);
    assert.equal((await s.call('POST', `/api/rooms/${id}/post`, { as: who, text: 'By the side door' })).status, 409);
    assert.equal((await s.call('POST', `/api/rooms/${id}/read`, { as: who })).status, 409);
    assert.match((await s.call('POST', `/api/rooms/${id}/join`, { session: 'sess-12345' })).body.error, /Let back in/);
    assert.equal((await s.call('POST', `/api/rooms/${id}/remove`, { participant: 'you' })).status, 400);
    assert.equal((await s.call('POST', `/api/rooms/${id}/remove`, {})).status, 404);
    assert.equal((await s.call('POST', `/api/rooms/${id}/let-back`, { participant: who })).body.participants[1].removed, undefined);

    // A wait the app gives up on is not a refusal.
    const gaveUp = new AbortController();
    const wait = fetch(`http://127.0.0.1:${s.port}/api/tools/wait_for_messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ as: 'codex', connection: 'conn-12345', session: 'sess-12345', args: {}, holdMs: 5_000 }),
      signal: gaveUp.signal,
    }).catch(() => 'cancelled');
    const listening = async () => (await s.call('GET', '/api/connections')).body.apps.find((a: any) => a.app === 'codex').open[0].sessions[0].listening;
    while (!(await listening())) await new Promise((r) => setTimeout(r, 5));
    gaveUp.abort();
    assert.equal(await wait, 'cancelled');
    while (await listening()) await new Promise((r) => setTimeout(r, 5));
    assert.equal(readFileSync(join(runs, 'board', 'connections.jsonl'), 'utf8').split('tool.refused').length - 1, 2);
  } finally {
    await s.close();
  }
});

test('your post over the route can name who it is for', async () => {
  const s = await startBoard(tempRuns());
  try {
    const id = (await s.call('POST', '/api/rooms', {})).body.id;
    const post = (body: object) => s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'Hi', ...body });
    const tool = (connection: string, name: string, args: unknown = {}, more = {}) => s.call('POST', `/api/tools/${name}`, { as: 'claude', connection, args, ...more });
    for (const [c, temp] of [['conn-aaaaa', 'temp-1'], ['conn-bbbbb', 'temp-2']]) {
      await tool(c, 'read_messages', { room: 1 });
      assert.equal((await post({ to: [temp] })).status, 404, 'nobody can write to one that only looks in');
      assert.equal((await s.call('POST', `/api/rooms/${id}/join`, { session: c })).status, 201);
    }
    assert.equal('to' in (await post({})).body, false, 'for everyone unless you say otherwise');
    for (const c of ['conn-aaaaa', 'conn-bbbbb']) await tool(c, 'read_messages', { room: 1 });
    assert.deepEqual((await post({ text: 'Only B', to: ['B'] })).body.to, ['temp-2'], 'the log goes by the id that never changes');
    assert.equal((await tool('conn-aaaaa', 'wait_for_messages', {}, { holdMs: 20 })).body.status, 'waiting');
    assert.deepEqual((await tool('conn-bbbbb', 'wait_for_messages', {}, { holdMs: 20 })).body.messages.map((m: any) => [m.text, m.to]), [['Only B', ['Agent B']]]);
    for (const [to, status] of [[[], 400], ['B', 400], [null, 400], [['Q'], 404], [['you'], 400]] as const) assert.equal((await post({ to })).status, status, JSON.stringify(to));
    await s.call('POST', `/api/rooms/${id}/remove`, { participant: 'B' });
    assert.equal((await post({ to: ['B'] })).status, 409);
  } finally {
    await s.close();
  }
});
