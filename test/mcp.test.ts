// The real src/mcp.ts as a separate process, against a temporary board. The
// opening messages are the ones Claude Code and Codex sent in the Stage 0 check.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { PROJECT_ROOT } from '../src/config.ts';
import { startBoard } from './board-server.ts';

/** Waits on another process, so by the clock (until() in helpers.ts only waits for work in this one). */
async function eventually(cond: () => boolean | Promise<boolean>, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    assert.ok(Date.now() < end, 'condition never became true');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const CLAUDE_INFO = { name: 'claude-code', title: 'Claude Code', version: '2.1.340', description: "Anthropic's agentic coding tool", websiteUrl: 'https://claude.com/claude-code' };
const CLAUDE_CAN = { roots: { listChanged: true }, elicitation: { form: {}, url: {} } };
const CODEX_INFO = { name: 'codex-mcp-client', title: 'Codex', version: '0.178.0-alpha.5' };
const CODEX_CAN = { experimental: { 'codex/auth-change': {} }, extensions: { 'codex/connection-lease': {} }, elicitation: { form: {}, url: {} } };
const probe = (clientInfo: unknown, clientCapabilities: unknown) => ({
  _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': clientInfo, 'io.modelcontextprotocol/clientCapabilities': clientCapabilities },
});
const OPENING: Record<'claude' | 'codex', any[]> = {
  claude: [
    { jsonrpc: '2.0', id: 'server-discover-probe-1', method: 'server/discover', params: probe(CLAUDE_INFO, { ...CLAUDE_CAN, extensions: { 'io.modelcontextprotocol/tasks': {} } }) },
    { method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: CLAUDE_CAN, clientInfo: CLAUDE_INFO }, jsonrpc: '2.0', id: 0 },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { method: 'tools/list', jsonrpc: '2.0', id: 1 },
  ],
  codex: [
    { jsonrpc: '2.0', id: 0, method: 'server/discover', params: probe(CODEX_INFO, CODEX_CAN) },
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: CODEX_CAN, clientInfo: CODEX_INFO } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: { progressToken: 0 } } },
  ],
};

/** `session` is what Claude Code would put in the program's environment. Never the one these tests may themselves run in. */
function start(app: string, port: number, more: string[] = [], session?: string) {
  const { CLAUDE_CODE_SESSION_ID: _ours, ...env } = process.env;
  if (session !== undefined) env.CLAUDE_CODE_SESSION_ID = session;
  const child = spawn(process.execPath, [join(PROJECT_ROOT, 'src', 'mcp.ts'), '--as', app, '--port', String(port), ...more], { stdio: 'pipe', env });
  const out: any[] = [];
  let stderr = '';
  createInterface({ input: child.stdout }).on('line', (l) => out.push(JSON.parse(l))); // anything but JSON on stdout fails here
  child.stderr.on('data', (d) => (stderr += d));
  const ended = new Promise<number | null>((r) => child.on('close', r));
  let next = 100;
  const send = (m: unknown) => child.stdin.write(`${typeof m === 'string' ? m : JSON.stringify(m)}\n`);
  const answer = async (id: unknown) => {
    await eventually(() => out.some((m) => m.id === id), 15_000);
    return out.find((m) => m.id === id);
  };
  /** Starts a tool call. Asking for `result` waits for what the agent would read. */
  const call = (name: string, args: unknown = {}, meta: Record<string, unknown> = {}) => {
    const id = next++;
    send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, _meta: meta } });
    return {
      id,
      get result() {
        return answer(id).then(({ result: r }) => ({ isError: r.isError === true, text: r.content[0].text as string, data: r.isError ? null : JSON.parse(r.content[0].text) }));
      },
    };
  };
  const open = async () => {
    for (const m of OPENING[app as 'claude' | 'codex']) send(m);
    return answer(OPENING[app as 'claude' | 'codex'].at(-1).id);
  };
  const close = () => (child.stdin.end(), ended);
  return { child, out, send, answer, call, open, close, ended, stderr: () => stderr };
}

const tempRuns = () => mkdtempSync(join(tmpdir(), 'geotalk-mcp-'));

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

for (const app of ['claude', 'codex'] as const) {
  test(`${app}: the opening it really sends, a post, a read, and goodbye`, async () => {
    const s = await startBoard(tempRuns());
    const m = start(app, s.port);
    try {
      const listed = await m.open();
      const [discover, init] = OPENING[app];
      assert.equal((await m.answer(discover.id)).error.code, -32601);
      const opened = (await m.answer(init.id)).result;
      assert.equal(opened.protocolVersion, init.params.protocolVersion);
      assert.match(opened.instructions, /only once this session's user has brought up geotalk/);
      assert.equal(listed.result.tools.length, 4);

      const id = (await s.call('POST', '/api/rooms', { title: 'R' })).body.id;
      await s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'Hello app' });
      assert.equal((await m.call('list_rooms').result).data.rooms[0].room, '1');
      assert.equal((await m.call('read_messages', { room: id }).result).data.messages[0].text, 'Hello app');
      assert.equal((await m.call('post_message', { room: id, text: 'Hello you' }).result).data.posted, 2);
      const wrong = await m.call('post_message', { room: id }).result;
      assert.deepEqual([wrong.isError, wrong.text], [true, 'post_message: "text" is missing.']);

      const mine = async () => (await s.call('GET', '/api/connections')).body.apps.find((a: any) => a.app === app).open;
      assert.match((await mine())[0].client, app === 'claude' ? /^claude-code 2/ : /^codex-mcp-client 0/);
      assert.equal(await m.close(), 0);
      assert.equal((await mine()).length, 0, 'it said goodbye');
      assert.equal(m.stderr(), '');
    } finally {
      m.child.kill();
      await s.close();
    }
  });
}

test('without geotalk running, the tools are still listed and a call says how to start it', async () => {
  const m = start('codex', await freePort());
  try {
    assert.equal((await m.open()).result.tools.length, 4);
    for (const name of ['list_rooms', 'wait_for_messages']) {
      const r = await m.call(name, name === 'list_rooms' ? {} : { room: 'x' }).result;
      assert.ok(r.isError);
      assert.match(r.text, /isn't running.*npm start/);
    }
    assert.equal(await m.close(), 0);
  } finally {
    m.child.kill();
  }
});

test('a wait lasts through a geotalk restart', async () => {
  const runs = tempRuns();
  let s = await startBoard(runs);
  const { port } = s;
  const m = start('codex', port, ['--max-wait', '60']);
  try {
    await m.open();
    const id = (await s.call('POST', '/api/rooms', {})).body.id;
    await m.call('read_messages', { room: id }).result;
    const wait = m.call('wait_for_messages');
    await eventually(async () => (await s.call('GET', '/api/connections')).body.apps[1].open[0]?.sessions[0]?.listening === true, 5_000);
    await s.close();
    s = await startBoard(runs, { port });
    await s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'Still there?' });
    assert.equal((await wait.result).data.messages[0].text, 'Still there?');
  } finally {
    m.child.kill();
    await s.close();
  }
});

test('a wait ends at its longest time, and can be cancelled', async () => {
  const s = await startBoard(tempRuns());
  const m = start('claude', s.port, ['--max-wait', '1']);
  const long = start('claude', s.port, ['--max-wait', '60']);
  try {
    await Promise.all([m.open(), long.open()]);
    const id = (await s.call('POST', '/api/rooms', {})).body.id;
    for (const x of [m, long]) {
      await x.call('read_messages', { room: id }).result;
      await x.call('post_message', { room: id, text: 'I am in', private: true }).result; // a private note joins, and wakes nobody
    }
    const nothing = (await m.call('wait_for_messages').result).data;
    assert.equal(nothing.status, 'nothing_new');
    assert.deepEqual(nothing.rooms, [{ room: '1', you_are: 'Agent A', app_posts_left: 20, participants: [{ name: 'Agent B', status: 'busy' }] }]);

    const wait = long.call('wait_for_messages');
    const waiting = async () => (await s.call('GET', '/api/connections')).body.apps[0].open.some((c: any) => c.sessions.some((x: any) => x.listening));
    await eventually(waiting, 5_000);
    long.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: wait.id, reason: 'stopped' } });
    await eventually(async () => !(await waiting()), 5_000);
    await s.call('POST', `/api/rooms/${id}/post`, { as: 'you', text: 'Not lost' });
    assert.equal((await long.call('read_messages', { room: id }).result).data.messages[0].text, 'Not lost', 'a cancelled wait takes no messages with it');
    assert.ok(!long.out.some((o) => o.id === wait.id), 'a cancelled call gets no answer');
  } finally {
    m.child.kill();
    long.child.kill();
    await s.close();
  }
});

test('a session keeps its place: after a geotalk restart, after an app restart, or by asking for it', async () => {
  const runs = tempRuns();
  let ahead = 0;
  const now = () => Date.now() + ahead;
  let s = await startBoard(runs, { now });
  const { port } = s;
  const mine: ReturnType<typeof start>[] = [];
  const helper = async (app: 'claude' | 'codex', session?: string) => {
    const m = start(app, port, ['--max-wait', '60'], session);
    mine.push(m);
    await m.open();
    return m;
  };
  const SESSION = '0a1b2c3d-1111-4222-8333-444455556666';
  try {
    const id = (await s.call('POST', '/api/rooms', {})).body.id;
    const you = async (m: ReturnType<typeof start>, args: object = {}, meta = {}) => (await m.call('read_messages', { room: id, ...args }, meta).result);
    const claude = await helper('claude', SESSION);
    const plain = await helper('claude', 'not/an id');
    const codex = await helper('codex', SESSION); // Codex doesn't get its session from there
    const thread = { sessionId: '01998877-aaaa-7bbb-8ccc-ddddeeeeffff', threadId: 'thread-of-a-subagent' };
    // A private note joins too, and wakes nobody.
    const join = async (m: ReturnType<typeof start>, meta = {}) => (await m.call('post_message', { room: id, text: 'I am in', private: true }, meta).result);
    assert.equal((await you(claude)).data.you_are, 'Temp 1');
    assert.equal((await join(claude)).data.you_are, 'Agent A');
    assert.equal((await join(plain)).data.you_are, 'Agent B');
    assert.equal((await join(codex, thread)).data.you_are, 'Agent C');
    assert.equal((await join(codex)).data.you_are, 'Agent D', 'a call without a session id goes by its connection');
    assert.equal((await you(await helper('claude', SESSION))).data.you_are, 'Agent A', 'two programs, one session');

    await s.close();
    s = await startBoard(runs, { port, now });
    assert.deepEqual([(await you(claude)).data.you_are, (await you(plain)).data.you_are, (await you(codex, {}, thread)).data.you_are], ['Agent A', 'Agent B', 'Agent C'], 'geotalk restarted');

    await Promise.all(mine.map((m) => m.close()));
    assert.equal((await you(await helper('claude', SESSION))).data.you_are, 'Agent A', 'the app restarted, same session id');
    assert.equal((await you(await helper('codex'), {}, thread)).data.you_are, 'Agent C');
    const back = await helper('claude');
    const early = await you(back, { as: 'Agent B' });
    assert.equal(early.isError, true);
    assert.match(early.text, /^Geotalk has just started\. Ask again in \d+ seconds\.$/, 'too soon after the start');
    ahead = 61_000;
    await s.call('POST', '/api/connections/hello', { connection: 'keeps-the-clock', as: 'claude' });
    assert.equal((await you(back, { as: 'Agent B' })).data.you_are, 'Agent B');
    assert.equal((await you(back)).data.you_are, 'Agent B', 'and it keeps it');
    assert.equal((await s.call('GET', `/api/rooms/${id}`)).body.participants.length, 5, 'nobody was added');
  } finally {
    for (const m of mine) m.child.kill();
    await s.close();
  }
});

test('a wait in chosen rooms keeps to them across a geotalk restart', async () => {
  const runs = tempRuns();
  let s = await startBoard(runs);
  const { port } = s;
  const m = start('claude', port, ['--max-wait', '60'], '0a1b2c3d-1111-4222-8333-444455556666');
  try {
    const [one, two] = [(await s.call('POST', '/api/rooms', {})).body.id, (await s.call('POST', '/api/rooms', {})).body.id];
    await m.open();
    for (const id of [one, two]) await m.call('post_message', { room: id, text: 'In', private: true }).result;
    const wait = m.call('wait_for_messages', { rooms: ['2'] });
    const listening = async () => (await s.call('GET', '/api/connections')).body.apps[0].sessions.some((x: any) => x.listening);
    await eventually(listening, 5_000);
    await s.close();
    s = await startBoard(runs, { port });
    await eventually(listening, 10_000);
    await s.call('POST', `/api/rooms/${one}/post`, { as: 'you', text: 'Not this one' });
    await s.call('POST', `/api/rooms/${two}/post`, { as: 'you', text: 'This one' });
    const heard = (await wait.result).data;
    assert.deepEqual([heard.room, heard.messages.map((x: any) => x.text)], ['2', ['This one']]);
  } finally {
    m.child.kill();
    await s.close();
  }
});

test('broken lines, unknown methods and wrong start options', async () => {
  const m = start('codex', await freePort());
  try {
    m.send('{ not json');
    m.send('[]');
    m.send({ jsonrpc: '2.0', id: 'p', method: 'ping' });
    m.send({ jsonrpc: '2.0', id: 'u', method: 'resources/list' });
    m.send({ jsonrpc: '2.0', id: 'i', method: 'initialize', params: { protocolVersion: '1999-01-01' } });
    assert.deepEqual((await m.answer('p')).result, {});
    assert.equal((await m.answer('u')).error.code, -32601);
    assert.equal((await m.answer('i')).result.protocolVersion, '2025-11-25');
    assert.deepEqual(m.out.filter((o) => o.id === null).map((o) => o.error.code), [-32700, -32600]);
  } finally {
    m.child.kill();
  }
  assert.equal(await start('you', 4317).ended, 2);
});
