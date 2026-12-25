// The page's own rules: one draft per room, links to messages, and where a day begins.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afterSending, newDraft, requestFor, type Draft } from '../web/src/drafts.ts';
import { linkTo, newDay, readLink, roomOf } from '../web/src/links.ts';

/** The draft after a try to send it that got no answer. */
const tried = (draft: Draft): Draft => ({ ...draft, tried: [...draft.tried, { text: draft.text, to: draft.to, request: requestFor(draft) }] });

test('the same message is sent with the same id again, whatever happened to the draft in between', () => {
  const first = tried({ ...newDraft(), text: 'Hello', to: ['A', 'B'] });
  const { request } = first.tried[0];
  assert.equal(requestFor(first), request);
  assert.equal(requestFor({ ...first, to: ['B', 'A'], text: 'Hello\n' }), request, 'as geotalk compares them');
  const second = tried({ ...first, text: 'Hello!' });
  assert.notEqual(second.tried[1].request, request);
  assert.equal(requestFor({ ...second, text: 'Hello' }), request, 'changed, tried, and changed back');
  for (const other of [{ to: ['A'] }, { to: [] }, { text: 'Bye' }]) assert.notEqual(requestFor({ ...first, ...other }), request);
  const everyone = tried({ ...newDraft(), text: 'Hello' });
  assert.equal(requestFor({ ...everyone, to: [] }), everyone.tried[0].request, 'ticking Everyone again changes nothing');
});

test('once a draft is sent the box is empty and for everyone, but keeps what came since', () => {
  const sent = tried({ ...newDraft(), text: 'Hello', to: ['A'] });
  const left = (change: Partial<Draft>) => {
    const { text, to, tried: rest } = afterSending({ ...sent, ...change }, sent);
    assert.deepEqual(rest, [], 'the same words again are a new post');
    return [text, to];
  };
  assert.deepEqual(left({}), ['', []]);
  assert.deepEqual(left({ text: 'Hello\nAnd one more thing' }), ['And one more thing', []]);
  assert.deepEqual(left({ text: 'Something else' }), ['Something else', []]);
  assert.deepEqual(left({ text: 'Hello again', to: ['B'] }), ['again', ['B']]);
});

test('a link names the room by its number, or by its id without one', () => {
  const rooms = [{ id: '2026-12-24_021429_ab12', number: 23 }, { id: '2026-12-25_000000_cd34', number: null }];
  for (const room of rooms) {
    const link = readLink(linkTo(room, 12));
    assert.equal(link?.message, 12);
    assert.equal(roomOf(link!, rooms), room);
  }
  assert.equal(linkTo(rooms[0], 12), '#room-23-message-12');
  assert.equal(roomOf({ room: '99', message: 1 }, rooms), undefined);
  assert.equal(roomOf({ room: 'null', message: 1 }, rooms), undefined, 'a room without a number is not called null');
  for (const other of ['', '#main', '#room-23', '#room-23-message-0', '#room-23-message-x', '#room-<b>-message-1']) assert.equal(readLink(other), null);
});

test('a day line comes before the first message, and where the local day changes', () => {
  const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
  assert.equal(newDay(at(24, 1), undefined), at(24, 1));
  assert.equal(newDay(at(24, 23), at(24, 1)), null);
  assert.equal(newDay(at(25, 0), at(24, 23)), at(25, 0));
  assert.equal(newDay(null, at(24, 1)), null, 'an old log can lack the time');
});
