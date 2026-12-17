import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { JsonlLog, readLog } from '../src/log.ts';

test('a log reads back what was written, in order', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'geotalk-test-')), 'run.jsonl');
  const log = new JsonlLog(file);
  log.write('first', { n: 1 });
  log.write('second', { n: 2 });
  const { events, skipped } = readLog(file);
  assert.equal(skipped, 0);
  assert.deepEqual(events.map((e) => [e.type, e.n]), [['first', 1], ['second', 2]]);
  assert.match(String(events[0].at), /^\d{4}-\d\d-\d\dT/);
});

test('unreadable lines, such as one cut off by a crash, are skipped and counted', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'geotalk-test-')), 'run.jsonl');
  writeFileSync(file, '{"type":"ok","n":1}\n{"no_type":true}\n{"type":"ok","n":2}\n{"type":"cut', 'utf8');
  const { events, skipped } = readLog(file);
  assert.equal(events.length, 2);
  assert.equal(skipped, 2);
});
