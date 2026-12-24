// Which sessions are connected, and your switch for each app.

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Connections, connectionsLog, EXPIRE_MS } from '../src/connections.ts';

const ID = '11111111-aaaa';

function make(file = join(mkdtempSync(join(tmpdir(), 'geotalk-conn-')), 'board', 'connections.jsonl')) {
  const clock = { ms: Date.parse('2026-12-22T10:00:00Z') };
  let changes = 0;
  const c = new Connections({ ...connectionsLog(file), now: () => clock.ms, onChange: () => (changes += 1) });
  return { c, clock, file, changes: () => changes, app: (app: string) => c.snapshot().find((a) => a.app === app)! };
}
const types = (file: string) => connectionsLog(file).events.map((e) => e.type);

test('a session is listed until it says goodbye or falls silent', () => {
  const { c, clock, file, app, changes } = make();
  c.hello(ID, 'codex', 'Codex 0.180');
  assert.deepEqual(app('codex').open.map((o) => [o.id, o.client]), [[ID, 'Codex 0.180']]);
  assert.equal(app('claude').open.length, 0);
  const before = changes();
  for (let i = 0; i < 5; i++) {
    clock.ms += 20_000;
    c.hello(ID, 'codex', 'Codex 0.180');
    c.expire();
  }
  assert.equal(changes(), before, 'later hellos change nothing');
  clock.ms += EXPIRE_MS + 1;
  c.expire();
  assert.equal(app('codex').open.length, 0);
  c.hello(ID, 'codex', 'Codex 0.180');
  c.bye(ID);
  c.bye(ID);
  assert.deepEqual(types(file), ['connections.created', 'connection.opened', 'connection.closed', 'connection.opened', 'connection.closed'], 'hellos are not logged');
});

test('tool calls are logged and shown, and a wait shows where', () => {
  const { c, file, app } = make();
  c.hello(ID, 'claude', 'claude-code 2.1');
  c.called('claude', 'wait_for_messages', 'r1', ID);
  c.waiting(ID, 'r1');
  assert.deepEqual([app('claude').open[0].lastTool, app('claude').open[0].waitingIn], ['wait_for_messages', 'r1']);
  c.waitEnded(ID, true);
  assert.equal(app('claude').open[0].waitingIn, 'r1', 'a long wait is many requests in a row');
  c.waiting(ID, 'r1');
  c.waitEnded(ID, false);
  assert.equal(app('claude').open[0].waitingIn, undefined);
  c.called('claude', 'list_rooms', undefined, 'unknown-connection');
  assert.deepEqual(connectionsLog(file).events.at(-1)?.tool, 'list_rooms');
  assert.throws(() => c.called('codex', 'list_rooms', undefined, ID), /another app/);
  assert.throws(() => c.hello(ID, 'codex', 'x'), /another app/);
  assert.throws(() => c.hello('<b>', 'codex', 'x'), /needs an id/);
});

test('the switch and the last activity survive a restart', () => {
  const { c, file, app } = make();
  assert.equal(app('codex').on, true);
  c.called('codex', 'list_rooms', undefined, undefined);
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
