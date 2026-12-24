// The routes, on a temporary port with a temporary runs folder. Agents are
// echo agents (no process, no tokens); Claude and Codex are listed as missing.

import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PROJECT_ROOT } from '../src/config.ts';
import { Installer, type RunResult } from '../src/install.ts';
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
    const created = await s.call('POST', '/api/rooms', { title: 'Plan room' });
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

test('private posts reach only their author and you', async () => {
  const s = await startBoard(tempRuns());
  try {
    const id = (await s.call('POST', '/api/rooms', {})).body.id;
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

test('reading through the route gives each participant its own view', async () => {
  const s = await startBoard(tempRuns());
  try {
    const created = await s.call('POST', '/api/rooms', { agents: [{ kind: 'echo', brief: 'Keep it short.' }], turnLimit: 1, opening: 'Hi' });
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
    const id = (await s.call('POST', '/api/rooms', { title: 'Tools' })).body.id;
    await s.call('POST', '/api/connections/hello', { connection: 'conn-12345', as: 'codex', client: 'Codex 0.180' });
    const tool = (name: string, args: unknown, as = 'codex') => s.call('POST', `/api/tools/${name}`, { as, connection: 'conn-12345', args });
    assert.equal((await tool('post_message', { room: id, text: 'Hi' })).body.you_are, 'Codex app');
    assert.equal((await tool('post_message', { room: id, text: 'Hi' }, 'you')).status, 400, 'the tools never act as you');
    assert.equal((await tool('post_message', { room: id })).status, 400);
    assert.equal((await tool('read_messages', { room: 'nope' })).status, 404);
    const app = async () => (await s.call('GET', '/api/connections')).body.apps.find((a: any) => a.app === 'codex');
    assert.deepEqual([(await app()).rooms, (await app()).open[0].client], [[{ id, title: 'Tools' }], 'Codex 0.180']);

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
