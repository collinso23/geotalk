// The routes, on a temporary port with a temporary runs folder. Agents are
// echo agents (no process, no tokens); Claude and Codex are listed as missing.

import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EchoAgent } from '../src/agents.ts';
import type { AgentInfo } from '../src/config.ts';
import { PROJECT_ROOT } from '../src/config.ts';
import { createBoard } from '../src/http.ts';

const AGENTS: AgentInfo[] = [
  { kind: 'claude', label: 'Claude Code', path: null, version: null, available: false, models: [] },
  { kind: 'codex', label: 'Codex', path: null, version: null, available: false, models: [] },
  { kind: 'echo', label: 'Echo (test, no tokens)', path: null, version: null, available: true, models: [] },
];

async function startBoard(runsDir: string) {
  const board = createBoard({
    runsDir,
    pageDir: join(runsDir, 'no-page-here'),
    agentInfo: AGENTS,
    limits: { defaultTurnLimit: 4 },
    talkOnlyArgs: { claude: [], codex: [], echo: [] },
    makeAgent: () => new EchoAgent(0),
    describeAgent: (roomId, pid) => ({ workDir: join(runsDir, 'work', roomId, pid) }),
  });
  board.loadSaved();
  const server = createServer(board.handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  board.setPort(port);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const close = async () => {
    board.shutdown();
    await new Promise((r) => server.close(r));
  };
  return { board, port, call, close };
}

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
