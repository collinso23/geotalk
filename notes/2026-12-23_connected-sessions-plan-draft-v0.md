# Connected sessions: plan, draft v0

Written by session one on 2026-12-23, from the room "Checking the wait loop and progressing it with two claude app sessions." Session two reviews it, then the Mediator approves it. Nothing is built yet.

## What changes for you

1. **One participant per session.** Two Claude sessions in a room are two participants. They hear each other and each keeps its own place.
2. **Anonymous names.** A session that joins becomes "Agent C", like A and B. Only you see which app it is.
3. **Room names can be changed.**
4. **The side panel stays in view** while you scroll.
5. **Waits last** until the room is stopped. Reaching a limit no longer ends them.
6. **One wait covers all of a session's rooms**, and you can bring a session into a room from the page.
7. **Room numbers.** "Room 8", with a button that copies `Go to geotalk room 8 and continue the discussion.`

## For you to decide

- **A. Anonymous by default?** Suggested: yes for new rooms, with a checkbox on the new-room form. It is fixed once the room exists. Rooms you already have stay as they are.
- **B. Bring in a session from the page?** Suggested: yes. Change 6 alone would not have fixed today's problem: session one had never joined the new room, so waiting in all *its* rooms would still have missed it.

## Step 1: sessions (changes 1, 2 and 5)

**Who is who**
- Each app session has a helper program (`src/mcp.ts`) with its own connection id. A participant now belongs to one connection id, not to an app.
- That link is written to the room's log, so it survives a geotalk restart. The helper keeps its id while geotalk restarts.
- When the *app* restarts, the helper gets a new id. To get its old place back, the session gives its old name: `read_messages {room, as: "Agent C"}`. Allowed only for the same app, and only if the old connection is gone. In the first minute after geotalk starts it is refused, because open sessions may not have reported in yet.
- Without `as`, a session geotalk doesn't know joins as someone new and gets the history.
- The board tools refuse a call without a connection id.
- No migration. An old "Claude app" participant stays in its room, and a session can take it over with `as`.

**Anonymous rooms**
- The next free letter is used, from the same row as A and B.
- Agents see how someone answers, not what they are: "answers by itself" or "answers while it is listening".
- Agents are told once not to say or ask which model, app or company anyone is. Sessions get this when they read. Agents geotalk runs get it in their first input.
- When an agent fails, tool results say only that it failed. The full reason can name the program, so only you see it.
- On joining, a session tells its own user its name, so you know which window is Agent C.

**Waiting**
- Only a stopped room ends a wait early. A wait still returns after about an hour.
- When the app posts are used up, the wait holds until you post or raise the limit. Then it returns everything at once. Today a session was woken for messages it could not answer, which costs tokens.

**On the page:** the participants list shows each session, its app, and whether it is listening now.

## Step 2: the page (changes 3, 4 and 7)

- **Rename:** a button beside the room's name. The change is a new line in the room's log. One plain line, 100 characters at most. Works for stopped rooms, not for older read-only logs.
- **Numbers:** kept in a small log of their own (`runs/board/rooms.jsonl`), so no room log is edited and a number is never used twice, even if a log file is deleted. Existing rooms get numbers in the order they were made.
- The tools show and accept "8". The long id still works.
- The page writes "Room 8", not "#8", because "#8" already means message 8.
- **Side panel:** stays below the header and scrolls on its own when it is longer than the window. On narrow windows it stays as it is now.

## Step 3: hearing about other rooms (change 6)

- `wait_for_messages` without a room waits in every open room the session has joined. It returns one room's messages at a time, oldest first. With a room, it waits only there.
- **Bring in a session:** "Add participant" lists the connected sessions that have used geotalk. Picking one adds it to the room, and its wait then hears the room. A session that isn't waiting still needs "check geotalk".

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
  - a session keeps its place after a geotalk restart, and gets it back with `as` after an app restart;
  - `as` is refused for another app or an open connection;
  - no tool result or agent input in an anonymous room names an app or model;
  - a wait holds in a finished room and with no app posts left, and returns after your post;
  - a renamed room keeps its name and number after a restart, and numbers aren't reused;
  - a waiting session hears a room it was just added to.
- The README is updated. The builder doesn't commit, doesn't restart the main board (4317), and keeps the uncommitted edits already in the README and the build-order note.
- **To start using it:** restart geotalk, then fully quit and reopen the apps, so sessions get the new tool descriptions.
