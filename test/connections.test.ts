// Which sessions are connected, and your switch for each app.

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Connections, connectionsLog, EXPIRE_MS, type Caller } from '../src/connections.ts';

const ID = '11111111-aaaa';
const codex: Caller = { app: 'codex', connection: ID, client: 'Codex 0.180' };
const claude: Caller = { app: 'claude', connection: ID, client: 'claude-code 2.1' };

function make(file = join(mkdtempSync(join(tmpdir(), 'geotalk-conn-')), 'board', 'connections.jsonl')) {
  const clock = { ms: Date.parse('2026-12-22T10:00:00Z') };
  let changes = 0;
  const c = new Connections({ ...connectionsLog(file), now: () => clock.ms, onChange: () => (changes += 1) });
  return { c, clock, file, changes: () => changes, app: (app: string) => c.snapshot().find((a) => a.app === app)! };
}
const types = (file: string) => connectionsLog(file).events.map((e) => e.type);

test('a session is listed until it says goodbye or falls silent', () => {
  const { c, clock, file, app, changes } = make();
  c.hello(codex);
  assert.deepEqual(app('codex').open.map((o) => [o.id, o.client]), [[ID, 'Codex 0.180']]);
  assert.equal(app('claude').open.length, 0);
  const before = changes();
  for (let i = 0; i < 5; i++) {
    clock.ms += 20_000;
    c.hello(codex);
    c.expire();
  }
  assert.equal(changes(), before, 'later hellos change nothing');
  clock.ms += EXPIRE_MS + 1;
  c.expire();
  assert.equal(app('codex').open.length, 0);
  c.hello(codex);
  c.bye(ID);
  c.bye(ID);
  assert.deepEqual(types(file), ['connections.created', 'connection.opened', 'connection.closed', 'connection.opened', 'connection.closed'], 'hellos are not logged');
});

test('tool calls are logged and shown, and a wait shows as listening', () => {
  const { c, file, app } = make();
  const session = () => app('claude').open[0].sessions[0];
  c.hello(claude);
  assert.deepEqual(app('claude').open[0].sessions, [], 'nothing has used geotalk yet');
  c.called(claude, 'wait_for_messages', 'r1');
  const first = c.listening(claude);
  assert.deepEqual([session().link, session().lastTool, session().listening], [ID, 'wait_for_messages', true]);
  first(true);
  assert.equal(session().listening, true, 'a long wait is many requests in a row');
  const second = c.listening(claude);
  const other = c.listening(claude);
  second(false);
  assert.equal(session().listening, true, 'another wait of the same session goes on');
  other(false);
  assert.equal(session().listening, false);
  c.called({ app: 'claude', connection: 'unknown-connection' }, 'list_rooms');
  assert.deepEqual(connectionsLog(file).events.at(-1)?.tool, 'list_rooms');
  assert.equal(app('claude').open.length, 2, 'a connection the server lost track of is listed again');
  assert.throws(() => c.called(codex, 'list_rooms'), /another app/);
  assert.throws(() => c.hello(codex), /another app/);
  assert.throws(() => c.hello({ ...codex, connection: '<b>' }), /which session/);
  assert.throws(() => c.called({ app: 'codex', connection: undefined as any }, 'list_rooms'), /which session/);
  assert.throws(() => c.called({ ...codex, connection: '22222222-bbbb', session: 'a b' }, 'list_rooms'), /isn't a session id/);
});

test('a session id outlives its connection, and the log says whether there was one', () => {
  const { c, clock, file, app } = make();
  const S = 'session-1234';
  c.hello(claude, [S]);
  c.called({ ...claude, session: S }, 'list_rooms');
  c.hello({ ...claude, connection: '22222222-bbbb' }, [S]);
  const events = connectionsLog(file).events;
  assert.deepEqual(events.filter((e) => e.type !== 'connections.created').map((e) => e.session), [S, S, S]);
  c.bye(ID);
  assert.equal(c.isConnected('claude', S), true, 'the second program still serves it');
  assert.equal(c.isConnected('codex', S), false);
  assert.equal(app('claude').open[0].sessions[0].lastTool, 'list_rooms', 'it is the same session');
  clock.ms += EXPIRE_MS;
  assert.equal(c.isConnected('claude', S), true);
  c.bye('22222222-bbbb');
  assert.equal(c.isConnected('claude', S), false);
  assert.equal(c.isConnected('claude', undefined), false, 'a place that never had a session');

  const again = make(file);
  assert.equal(again.c.graceLeft(), EXPIRE_MS, 'in the first minute nobody is surely gone');
  again.clock.ms += EXPIRE_MS - 1;
  assert.equal(again.c.graceLeft(), 1);
  again.clock.ms += 5;
  assert.equal(again.c.graceLeft(), 0);
  again.c.hello({ ...claude, connection: '33333333-cccc' }, [S]);
  assert.equal(again.app('claude').open[0].sessions[0].lastTool, 'list_rooms', 'that it has used geotalk survives a restart');
});

test('the log says when the server starts and stops, and which stop belongs to which start', () => {
  const { c, file } = make();
  c.stopped();
  assert.deepEqual(types(file), [], 'a server that never started has nothing to stop');
  c.started();
  c.started();
  c.hello(claude);
  c.stopped();
  c.stopped();
  const crashed = make(file).c;
  crashed.started();
  make(file).c.started();
  const lines = connectionsLog(file).events.filter((e) => e.type.startsWith('server.'));
  assert.deepEqual(lines.map((e) => e.type), ['server.started', 'server.stopped', 'server.started', 'server.started'], 'each once; no stop is made up for the one that ended without');
  assert.equal(lines[0].run, lines[1].run);
  assert.equal(new Set(lines.map((e) => e.run)).size, 3);
});

test('the switch and the last activity survive a restart', () => {
  const { c, file, app } = make();
  assert.equal(app('codex').on, true);
  c.called(codex, 'list_rooms');
  c.setAccess('codex', false);
  assert.throws(() => c.checkAccess('codex'), /switched geotalk off for the Codex app/);
  c.checkAccess('claude');
  const again = make(file);
  assert.equal(again.app('codex').on, false);
  assert.ok(again.app('codex').lastActiveAt);
  assert.equal(again.app('codex').open.length, 0);
  again.c.setAccess('codex', true);
  assert.equal(make(file).app('codex').on, true);
});

test('how long a session has been away counts from its last call or the end of its wait', () => {
  const { c, clock, file } = make();
  const S = 'session-1234';
  const caller = { ...claude, session: S };
  c.hello(claude, [S]);
  assert.deepEqual(c.activity('claude', S), { listening: false }, 'it never used geotalk');
  c.called(caller, 'wait_for_messages', 'r1');
  const end = c.listening(caller);
  clock.ms += 30 * 60_000;
  assert.equal(c.activity('claude', S).listening, true);
  assert.equal(c.activity('codex', S).listening, false, 'only for its own app');
  end(false);
  assert.deepEqual(c.activity('claude', S), { listening: false, idleMs: 0 }, 'it just got something to answer');
  clock.ms += 90_000;
  assert.equal(c.activity('claude', S).idleMs, 90_000);
  assert.deepEqual(c.activity('claude', undefined), { listening: false });
  // The log's own times are real ones, not the clock's.
  const again = new Connections({ ...connectionsLog(file), now: () => Date.now() + 90_000 });
  const idle = again.activity('claude', S).idleMs ?? 0;
  assert.ok(idle >= 90_000 && idle < 120_000, `after a restart, from the logged call: ${idle}`);
});
