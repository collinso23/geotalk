// Older-format logs open read-only, and opening them never changes the file.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readArchive } from '../src/archive.ts';
import { BoardRoom } from '../src/board.ts';
import { PROJECT_ROOT } from '../src/config.ts';
import { JsonlLog, readLog } from '../src/log.ts';
import { YOU } from '../src/room.ts';
import { FakeAgent } from './helpers.ts';

const FIXTURE = join(PROJECT_ROOT, 'test', 'fixtures', 'format1-conversation.jsonl');
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

test('a format-1 conversation opens read-only, and the file is unchanged', () => {
  const before = hash(FIXTURE);
  const { events, skipped } = readLog(FIXTURE);
  const a = readArchive('format1-conversation', events, skipped);
  assert.equal(a.readOnly, true);
  assert.equal(a.format, 1);
  assert.equal(a.title, 'Opening: say hello in one line.');
  assert.equal(a.lineCount, 26);
  assert.equal(a.skipped, 0);
  assert.deepEqual(a.entries.map((e) => e.author), ['mediator', 'A', 'mediator', 'B', 'A', 'B']);
  assert.deepEqual(a.entries.map((e) => e.turn ?? null), [null, 1, null, 2, 3, 4]);
  assert.equal(hash(FIXTURE), before);
});

test('a current-format room log opens in the viewer too', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'geotalk-test-')), 'room.jsonl');
  const b = BoardRoom.create(
    'r',
    { title: 'Viewer check', settings: { turnLimit: 2, announceLabels: true }, agents: [{ kind: 'echo' }, { kind: 'echo' }] },
    { log: new JsonlLog(file), onChange: () => {}, makeAgent: (p) => new FakeAgent(p.id) },
  );
  b.post(YOU, 'Opening');
  await b.settled();
  const a = readArchive('r', readLog(file).events);
  assert.deepEqual([a.format, a.newer], [4, false]);
  assert.equal(a.title, 'Viewer check');
  assert.deepEqual(a.entries.map((e) => `${e.author}: ${e.text}`), ['you: Opening', 'A: A reply 1', 'B: B reply 1']);
});

test('a log from a later format still opens read-only', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'geotalk-test-')), 'later.jsonl');
  writeFileSync(
    file,
    [
      { at: '2027-01-01T00:00:00.000Z', type: 'room.created', format: 5, title: 'From the future' },
      { at: '2027-01-01T00:00:01.000Z', type: 'thing.said', entry: { author: 'x', text: 'hello', at: '2027-01-01T00:00:01.000Z' } },
      { at: '2027-01-01T00:00:02.000Z', type: 'other' },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n',
  );
  const a = readArchive('later', readLog(file).events);
  assert.deepEqual([a.format, a.newer, a.title, a.lineCount, a.entries.length], [5, true, 'From the future', 3, 1]);
});

const RUNS = join(PROJECT_ROOT, 'runs');
const savedLogs = existsSync(RUNS) ? readdirSync(RUNS).filter((n) => n.endsWith('.jsonl')) : [];

test('every saved log in runs/ opens in the viewer, unchanged', { skip: savedLogs.length === 0 && 'no runs/ folder here' }, () => {
  for (const name of savedLogs) {
    const file = join(RUNS, name);
    const before = statSync(file).mtimeMs;
    const { events, skipped } = readLog(file);
    const a = readArchive(name, events, skipped);
    const posted = events.filter((e) => e.type === 'message.added' || e.type === 'entry.posted').length;
    assert.equal(a.entries.length, posted, name);
    assert.ok(a.title, name);
    assert.equal(statSync(file).mtimeMs, before, `${name} was not touched`);
  }
});
