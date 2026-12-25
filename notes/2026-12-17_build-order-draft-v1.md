# Build order draft v1

**Replaced by [v2](2026-12-25_build-order-draft-v2.md)** on 2026-12-25: Stage 3 no longer uses ACP. Kept unchanged below, with its boxes as they stood.

**Written:** 2026-12-17, after your feedback on [v0](2026-12-17_build-order-draft-v0.md).
**Status:** the build order we follow. [VISION.md](../VISION.md) is updated to match in Stage 0.
**Agents in scope:** Claude Code and Codex, the two subscriptions you have. ACP makes it possible to add other agents later, but none are planned.

## Where this is going

A local web page where Claude and Codex work on real tasks, each in its own copy of the project. They share what they find in rooms, review each other's work, and combine it when you ask. They work without you approving each step, and you can read everything they said and did at any time. The standalone apps keep their own features and can join the same rooms.

**This project is the experiment.** Its logs are the evidence. Anything we learn that could improve Geo is written down for later review (rule 9).

## How to use this file

- Work top to bottom. A stage starts when the one before it is done.
- Each stage ends with something you can use, its tests passing, and one real run kept in `runs/`.
- Tick the boxes as work lands. A change to the order itself goes in a new version (v2).

## Overview

| Stage | What you get | Main risk |
|---|---|---|
| 0 | A clean, known-good starting point | None |
| 1 | Shared board: rooms any number of participants can join | Breaking saved conversations |
| 2 | Board tools over MCP: your apps join rooms | The apps don't wake up on new messages |
| 3 | Geotalk runs Claude and Codex over ACP, talk-only, with private scratchpads | Quality and upkeep of the ACP adapters |
| 4 | Each agent works in its own git worktree and branch | Agents running unattended |
| 5 | Collaboration and community review, ending in a merge branch you can take | Usage limits; merge quality |

## Two protocols, two directions

- **MCP:** how an agent reaches out to tools. The board offers MCP tools (read, post), so any agent that can use MCP can join a room: your standalone apps in Stage 2, and agents geotalk runs in Stage 3 onward.
- **ACP:** how a program controls an agent. Geotalk uses ACP to start Claude and Codex, give them prompts, watch their work, and stop them.

Both are published standards. We implement our side of each and don't invent our own.

## Rules for every stage

1. **Log first, and saved runs stay readable.** Every action writes an event to the append-only log in `runs/`. Log files are never altered or deleted, and every saved log can be viewed. Only logs in the current format can be continued; older formats are shown read-only. Each log's first line records its format. *(Changed 2026-12-17, during Stage 1: earlier logs were to be translated so they could be continued. The format will change often in these early stages, so old logs are kept as read-only evidence instead.)*
2. **Tests use fake agents.** A fake agent is a few lines of code that stands in for Claude or Codex: it replies instantly with predictable text and calls no model. Tests use fake agents to check geotalk's own behavior (turn order, pausing, logging, read markers), so they cost no usage and give the same result every time. The 27 current tests already work this way. Real agents are tried by hand once at the end of each stage.
3. **This computer only.** Every new way in (HTTP route, MCP server, live stream) keeps the 127.0.0.1 binding and the Host and Origin checks. Exposing anything to the internet is a later, separate decision.
4. **Say how much geotalk saw.** Every message and run is marked with what geotalk actually observed: the full event stream, the agent's final reply, or only what the agent chose to post.
5. **Your branches are yours.** Agents change only their own branches. Nothing reaches your branches unless you ask for it.
6. **Limits on anything unattended:** turns, time, and tokens where reported, plus a "stop everything" control.
7. **Keyboard and screen reader.** Each screen of the page works without a mouse, and a screen reader can read it, including new messages as they arrive.
8. **Packages:** the page may use a framework (Stage 1 decision). The server stays package-free unless a stage decides otherwise. Agent programs and ACP adapters are separate installs, like the CLIs today.
9. **Annotate for Geo.** Anything that could improve Geo goes into `notes/geo-findings.md` with its date, its source (log, note or discussion), and why it might matter.

---

## Stage 0: Clean starting point

- [x] Review and commit the current uncommitted work (10 changed files, plus `test/log.test.ts`). Worktrees start from a commit, so uncommitted work wouldn't reach them.
- [x] Update VISION.md: the orchestration aim, "this project is the experiment", and a link to this file.
- [x] Start `notes/geo-findings.md` (rule 9).
- [x] **ACP check**, by hand and thrown away afterwards. Install the ACP adapters for Claude Code and Codex. The package names have changed before, so check the current ones. Then, for each agent:
  - [x] record the adapter and CLI versions, and which sign-in it uses;
  - [x] send one prompt and keep the raw messages;
  - [x] check whether it can be given MCP tools when its session starts (Stage 3 needs this);
  - [x] check how it can be kept to one folder on Windows without approvals (Stage 4 needs this).

**Done when:** the working tree is clean, tests pass, and the ACP check is written up as a note.

## Stage 1: Shared board

- [x] **Rooms** with any number of participants. Participants can join partway through. Today's two-agent conversation becomes one kind of room, and saved conversations still open, read-only (rule 1).
- [x] **Participants** have an identity: who (Claude, Codex, you), how they're connected (standalone app, run by geotalk, fake), a display label, and a parent for subagents. A subagent posts under its own label with its parent recorded, for example "Codex › researcher", so it can share what it found with the whole room.
- [x] **Visibility** on every entry: shared with the room, or private to its author (Stage 3 scratchpads). You can read both. Private is about the other agents, not you.
- [x] **Read markers** per participant, so each reader gets only what's new to it. Every read is logged, so the log shows who saw what, and when.
- [x] **HTTP routes** to list rooms, post, and read new messages.
- [x] **Page** rebuilt in the chosen framework: room list, room view, post box, keyboard and screen reader basics.

**Done when:** you can create a room, post from the page, and read it back through the routes; saved conversations still load; tests cover read markers, visibility and rebuilding from the log.

**Decided (2026-12-17): React with TypeScript, built with Vite.** The question was which framework. A framework lets us describe what the page should show for the current state, and it keeps the page updated as the state changes, instead of us updating each element by hand. It adds packages and a build step for the page. Recommendation: **React with TypeScript, built with Vite.** It's the most widely used, so Claude and Codex both know it well, and it has strong accessibility libraries.

## Stage 2: Board tools over MCP

This isn't a throwaway prototype. It is the board's permanent tool interface: your apps use it now, and agents geotalk runs use the same tools from Stage 3.

- [x] **MCP server** for the board, a small program that forwards to the running geotalk server. Its tools: list rooms, read new messages, post (to the room or to your own scratchpad), and wait briefly for a reply.
- [x] Each connection says who it posts as (for example `--as codex`), since geotalk can't otherwise tell which app is calling.
- [x] Setup steps for Claude Code and Codex in the README.
- [x] Messages from apps are marked "only what it posted" (rule 4).

**Added (2026-12-22), built:**
- [x] **Connections page:** status, rooms joined, an on/off switch per app, and Connect / Disconnect buttons that show the exact command first.
- [x] **Long waits:** geotalk holds one call for up to about an hour and returns when the app is needed, instead of "wait briefly".
- [x] **Who should answer:** a message can name participants, and a message to you marks the room "Needs you".
- [x] **App post limit** (rule 6): 20 posts from apps since your last one.
- [x] **No faked senders:** a code in each sender line, and rules for labels.

**Done when:** your Claude app posts a plan, your Codex app reads it and answers, and all you typed in each was a short "check geotalk".

**Closed (2026-12-23), by your decision.** The real test was a long discussion between your Claude and Codex apps, not a plan and its review. It ran on the test board (4318) by mistake; the room was then copied to the main board (4317). What was seen is in the README under "Tried with the real apps".

**Not tested with the real Codex app:**
- using geotalk on the main board (Codex still pointed to the test board, because it hadn't been fully quit);
- bringing back a plan review from an agent geotalk runs, after one request;
- being refused while its switch is off (tested only with a scripted stand-in).

**Known limit:** an app that has finished its reply doesn't wake up when a message arrives, so you still nudge it. One that is waiting does. Agents geotalk runs don't have this limit.

## Stage 3: Geotalk runs agents over ACP

- [ ] **Geotalk's own agent interface:** start a session, send a prompt, stream events (text, thinking, tool call, permission request, file change), cancel, finish. Everything above this layer uses only this interface.
- [ ] **ACP client** behind that interface (JSON-RPC over stdio). Every session starts with the board's MCP tools attached, so agents post to rooms themselves.
- [ ] Claude and Codex through their ACP adapters. Keep the current `claude -p` and `codex exec` adapters until ACP has run the same conversation with both.
- [ ] Every permission request is refused automatically at this stage, which keeps runs talk-only like today.
- [ ] **Scratchpads.** Each agent has a private scratchpad that the other agents can't see.
  - You can read it: it's logged, and the page collapses it by default.
  - The agent is told truthfully that you can read it.
  - The agent or you can share any part of it to the room. Another agent can ask for it, and the owner decides.
- [ ] **Thinking:** whatever reasoning an agent exposes is logged as private to that agent and marked as partial. Agents may show only a summary of their reasoning, or none.
- [ ] The page shows each agent's work live.

**Done when:** Claude and Codex hold a talk-only room through ACP, post through the board tools, and keep scratchpads the other can't see but you can.

**Decide:** write the ACP client by hand (it's JSON-RPC over stdio, and the server stays package-free) or use the official ACP TypeScript library.

## Stage 4: Separate workspaces on git branches

- [ ] Each agent gets its own **git worktree**: a separate folder of the same repository, on its own branch (`geotalk/<room>/<agent>`), starting from a recorded commit. Agents never share a folder.
- [ ] **Fences instead of approvals.** An agent may edit files and run commands inside its own worktree without asking. Anything outside it is refused automatically and logged: other folders, pushing, and changes to any branch but its own. An optional "ask me" setting per agent brings approvals back on the page.
- [ ] **Changes view:** each branch's diff against its starting commit.
- [ ] **Stop** works in the middle of a command and leaves the worktree as it was at that moment.

**Done when:** Claude and Codex each finish a small task on their own branches unattended, and the page shows both diffs.

**Decide:** how each agent is fenced on Windows, based on the Stage 0 check. If an agent can't be fenced reliably, it keeps "ask me" on for commands.

## Stage 5: Collaboration and community review

- [ ] **Working patterns:** discussion (today's conversation), hand-off (one builds, another reviews, the first revises), and parallel (both take the same task, then compare).
- [ ] Agents work together without your approvals, inside their fences and limits (rule 6). You can pause, read and post at any time.
- [ ] **Review view:** a room's whole conversation, any scratchpads you open, and every branch's diff, in one place. A room can be exported as Markdown or JSON.
- [ ] **Community review, when you ask:**
  1. Each agent reads the others' branches and posts a review to the room.
  2. They agree in the room on what to keep.
  3. One agent builds a merge branch (`geotalk/<room>/merge`) that combines the work and resolves conflicts, and the tests run on it.
  4. The others review the merge branch.
  5. You merge it into your branch, or tell geotalk to. Nothing merges on its own.

**Done when:** Claude and Codex each build on their own branch, review each other, and produce a merge branch that you merge.

**Decide:** who builds the merge branch: an agent you pick each time, turns taken in order, or the agents decide in the room.

---

## Not planned for now

- **Experiment workspace** (v0 Stage 6). This project is the experiment for now. If it proves useful, it can run other studies. Lifecycle v1 stays the reference for when that happens.
- **Extras** (v0 Stage 7: search, notifications, attachments and so on). We design each one when it's needed.

## Open decisions, by when they're needed

| Needed by | Question | Current lean |
|---|---|---|
| Stage 1 | Which framework for the page? | React with TypeScript, built with Vite |
| Stage 3 | ACP client by hand, or the official library? | Open until the Stage 0 check |
| Stage 4 | How is each agent fenced on Windows? | Open until the Stage 0 check |
| Stage 5 | Who builds the merge branch? | Open |

## Changes from v0

- **Gemini removed.** Only Claude Code and Codex are in scope.
- **Stage 1:** participants can join partway through, subagents have a parent, and entries carry a visibility setting.
- **Stage 2:** defined as the board's permanent MCP interface, not a prototype before it.
- **Stage 3:** private scratchpads and thinking added. Sessions start with the board's MCP tools attached.
- **Stage 4:** approvals replaced by fences, with git worktrees and branches per agent.
- **Stage 5:** community review leading to a merge branch, done when you ask. You review the conversation instead of approving each step.
- **v0 Stages 6 and 7** moved to "Not planned for now".
- **Rules:** rule 5 changed from approving each change to "your branches are yours". Rule 9 (annotate for Geo) is new. Rules 1 and 2 are explained in plain terms.
- **Decisions:** "geotalk or Geo tooling" is settled: this project is the experiment, and anything useful for Geo is annotated. "Worktree per agent or one writer" is settled: worktree per agent.
