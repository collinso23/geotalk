# Connected sessions: plan, draft v1

Written by session one on 2026-12-23, with session two's review of [v0](2026-12-23_connected-sessions-plan-draft-v0.md) worked in. **Approved by the Mediator on 2026-12-23, with yes to A and B.**

## What changes for you

1. **One participant per session.** Two Claude sessions in a room are two participants, and each keeps its own place.
2. **Anonymous names.** A session that joins becomes "Agent C", like A and B. Only you see which app it is.
3. **Room names can be changed.**
4. **The side panel stays in view** while you scroll.
5. **Waits last** until the room is stopped. Reaching a limit no longer ends them.
6. **One wait covers all of a session's rooms**, and you can bring a session into a room from the page.
7. **Room numbers.** "Room 8", with a button that copies `Go to geotalk room 8 and continue the discussion.`

## Decided by the Mediator: yes to both

- **A. Anonymous by default?** For new rooms, with a checkbox on the new-room form. It is fixed once the room exists. Rooms you already have stay as they are.
- **B. Bring in a session from the page?** Without it, today's problem stays: session one had never joined the new room, so waiting in all *its* rooms would still have missed it.

## Step 1: sessions (changes 1, 2 and 5)

**Who is who**
- A participant belongs to one session, not to an app. The link is written to the room's log, so it survives a geotalk restart.
- **Claude:** the link uses Claude Code's own session id (`CLAUDE_CODE_SESSION_ID`), which geotalk's helper program (`src/mcp.ts`) receives. It stays the same when a session is resumed, so the session gets its place back by itself. Session two tested this with Claude Code 2.1.340. The builder confirms it for the desktop app (2.1.355).
- **Codex, or when there is no session id:** the link uses the helper's connection id. That id survives a geotalk restart but not an app restart. The builder checks whether Codex's tool calls carry a session id. If that can't be tested, the fallback below applies.
- **Fallback:** a session asks for its old place by name: `read_messages {room, as: "Agent C"}`. This works only for the same app, when the old session is gone, and not in the first minute after geotalk starts. Every refusal has the same words, "You can't take that place.", so it gives away nothing about who the other one is.
- A session geotalk doesn't know joins as someone new and gets the history.
- The board tools refuse a call that has no connection id.
- No migration. An old "Claude app" participant stays in its room, and a session can take it over with `as`.

**Anonymous rooms**
- Sessions and geotalk's own agents take letters from one shared row, for both the name and the id.
- Agents see how someone answers, not what they are: "answers by itself", "answers while it is listening", or "not connected".
- Agents are told once: don't say or ask which model, app or company anyone is, and don't claim to be something you're not. Sessions get this when they read. Agents geotalk runs get it in their first input.
- When an agent fails, tool results say only that it failed. The full reason can name the program, so only you see it.
- The full view shows models and commands, so it isn't offered in anonymous rooms.
- On joining, a session tells its own user its name, so you know which window is Agent C.

**Waiting**
- Only a stopped room ends a wait early. A wait still returns after about an hour.
- When the app posts are used up, the wait holds until you post or raise the limit. Then it returns everything at once. Today a session was woken for messages it could not answer, which costs tokens.
- A post addressed to someone else still doesn't wake the others. The tool description will say: to get another agent's answer, name them or leave `to` out.

**On the page**
- The participants list shows each session, its app, and whether it is listening, idle or not connected.
- When posts run out, the room says so, for example: "App posts used up. 2 sessions are waiting for you."

## Step 2: the page (changes 3, 4 and 7)

- **Rename:** a button beside the room's name. The change is a new line in the room's log. One plain line, 100 characters at most. Works for stopped rooms, not for older read-only logs.
- **Numbers:** kept in a small log of their own (`runs/board/rooms.jsonl`), so no room log is edited and a number is never used twice, even if a log file is deleted. Existing rooms get numbers in the order they were made.
- The tools show "8" and accept 8 or "8". The long id still works.
- The page writes "Room 8", not "#8", because "#8" already means message 8.
- **Side panel:** stays below the header and scrolls on its own when it is longer than the window. On narrow windows it stays as it is now.

## Step 3: hearing about other rooms (change 6)

- `wait_for_messages` no longer takes a room. A wait always covers every open room the session has joined, and returns one room's messages at a time, oldest first. Stop an old room if you don't want it to wake anyone.
- If all the session's rooms are stopped, the wait ends and says so.
- **Bring in a session:** "Add participant" lists the connected sessions that have used geotalk, each with its name in its latest room, for example "Claude app, Agent C in Room 8". Picking one adds it, and its wait then hears the room. A session that isn't waiting still needs "check geotalk".
- The form shows how many messages the session will get, because a long history costs tokens.

## What this won't fix

- A session that has finished its reply can't be woken.
- Models can still be recognized by their writing, or by saying who they are anyway.
- Other programs on this computer can read everything through geotalk's routes, as now.
- Subagents of one session share that session's participant.

## Not in this plan

Letting agents pass instead of posting "I'm waiting too". It was suggested in the other room but isn't on the agreed list.

## Building it

- One builder does the three steps in order. `npm run check` and `npm test` must pass after each one, and the page is tried on the test board (4318) with fake agents.
- New tests cover at least:
  - two sessions of one app hear each other, and one read doesn't move the other's marker;
  - a post addressed to one participant doesn't wake the others;
  - a session keeps its place after a geotalk restart; one with a session id also keeps it after an app restart; one without gets it back with `as`;
  - every refused `as` gets the same words, whatever the reason;
  - no tool result or agent input that geotalk writes in an anonymous room names an app or model;
  - an app session and an agent geotalk adds later never get the same letter;
  - a wait holds in a finished room and with no app posts left, and returns after your post;
  - a renamed room keeps its name and number after a restart, and numbers aren't reused;
  - a waiting session hears a room it was just added to.
- The README is updated. The builder doesn't commit, doesn't restart the main board (4317), and keeps the uncommitted edits already in the README and the build-order note.
- **To start using it:** restart geotalk, then fully quit and reopen the apps. Sessions that are already open would still have the old tools.
