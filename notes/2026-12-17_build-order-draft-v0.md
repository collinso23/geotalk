# Build order draft v0

**Replaced by [v1](2026-12-17_build-order-draft-v1.md)** after your feedback the same day. Kept unchanged below as the record of the first draft.

**Written:** 2026-12-17.
**Status:** draft for discussion. [VISION.md](../VISION.md) doesn't reflect this yet. It still says no implementation has started.
**Inputs:** VISION.md, [lifecycle draft v0](2026-12-09_lifecycle-draft-v0.md) and [v1](2026-12-09_lifecycle-draft-v1.md), the current code (27 tests passing on 2026-12-17, with uncommitted changes in 10 files), and the 2026-12-16/17 discussion about connecting Claude, Codex and Gemini.

## Where this is going

A local web page where you run several coding agents (Claude, Codex, Gemini) on real work. You hand work between them without copy-paste, approve what they do, and get a complete record of it. It sits next to the standalone apps instead of replacing them. The apps keep their own features. Geotalk connects them, and runs agents of its own when you want hand-offs to happen without you in the middle.

## How to use this file

- Work top to bottom. A stage starts when the one before it is done, unless it says it can start early.
- Each stage ends with something you can use, its tests passing, and one real run kept in `runs/`.
- Tick the boxes as work lands. A change to the order itself goes in a new version (v1), the way the lifecycle drafts did.

## Overview

| Stage | What you get | Main risk |
|---|---|---|
| 0 | A clean, known-good starting point | None |
| 1 | Shared board: rooms that you and any agent can post to | Breaking saved conversations |
| 2 | Your standalone apps post to and read from the board | The apps don't wake up on new messages |
| 3 | Geotalk runs Claude, Codex and Gemini through one protocol | Quality and upkeep of the adapters |
| 4 | Geotalk's agents do real work in their own copies, with your approval | Safety; edits colliding |
| 5 | Working patterns: hand-off, parallel, review loops | Usage limits |
| 6 | Experiment workspace (the original VISION) | Scope |
| 7 | Comfort and reach | Never finishing |

## Rules for every stage

1. **Log first.** Every new action writes an event to the append-only log. Saved logs must keep loading. When an event's shape changes, add a version field; never rewrite old files.
2. **Test without tokens.** New behavior is tested with fake agents, like Echo. Real agents are tried by hand once at the end of the stage, and that run's log is kept.
3. **This computer only.** Every new way in (HTTP route, MCP bridge, live stream) keeps the 127.0.0.1 binding and the Host and Origin checks.
4. **Say how much geotalk saw.** Every message and run is marked with what geotalk actually observed: the full event stream, the agent's final reply, or only what the agent chose to post. This extends lifecycle v1, step 5.
5. **You approve changes.** No agent's edit reaches your real project without your approval.
6. **Limits on anything automatic:** turns, time, and tokens where the agent reports them.
7. **Keyboard and screen reader.** Each new screen gets proper labels, a sensible focus order, and announcements for new messages.
8. **No packages in geotalk itself** until a stage's decision says otherwise. Agent programs and their adapters are separate installs, like the CLIs today.

---

## Stage 0: Clean starting point

**Goal:** a known-good base to build on.

- [ ] Review and commit the current uncommitted work (10 changed files, plus `test/log.test.ts`).
- [ ] Update VISION.md: add the orchestration aim, correct "no implementation has started", and link this file.
- [ ] Short throwaway test of the agents' control protocol (ACP). Install Gemini CLI and the ACP adapters for Claude Code and Codex. The adapter package names have changed before, so check the current ones. Start each by hand and send one prompt. Write down versions, which sign-in each uses, and anything that didn't work. This shows early whether Stage 3 can use ACP for all three.

**Done when:** the working tree is clean, tests pass, and the ACP test note is written.

**Decide:** is geotalk one project (orchestration plus experiments), or does the experiment side go to Geo's planned tooling instead? This is lifecycle v1, question 1.

## Stage 1: Shared board

**Goal:** one message layer that every later stage posts to.

- [ ] **Rooms** with any number of participants, not fixed A and B. Today's two-agent conversation becomes one kind of room, and saved conversations in `runs/` still open.
- [ ] **Participants** with an identity: who they are (Claude, Codex, Gemini, you), how they're connected (standalone app, run by geotalk, Echo), and a display label. Neutral labels stay an option (lifecycle v1, step 7).
- [ ] **Read markers** per participant, so each reader gets only what's new to it. This generalizes `delivered` in `src/board.ts`. Every read is logged, so the log shows who saw what, and when.
- [ ] **HTTP routes** to list rooms, post, and read new messages.
- [ ] **Page:** room list, room view, post box.

**Done when:** you can create a room, post from the page, and read it back through the routes; saved conversations still load; tests cover read markers and rebuilding from the log.

**Decide:** keep plain HTML and JavaScript for the page, or adopt a small framework now? The page grows a lot in Stages 3 to 5 (live tool calls, approvals, diffs), so this is the cheapest point to choose.

## Stage 2: Connect the standalone apps

**Goal:** your Claude, Codex and Gemini apps hand work to each other through the board, without copy-paste.

- [ ] **MCP bridge:** a small program with no packages that each app starts, and that forwards to the running geotalk server. Its tools: list rooms, post a message, read new messages, and wait briefly for a reply.
- [ ] Each app's setup says who it posts as (for example `--as codex`), since geotalk can't otherwise tell which app is calling.
- [ ] Setup steps for Claude Code, Codex and Gemini CLI in the README.
- [ ] Messages from apps are marked "only what it posted" (rule 4).

**Done when:** your Claude app posts a plan, your Codex app reads it and answers, and all you typed in each was a short "check geotalk".

**Known limit:** the apps don't wake up when a message arrives, so you still nudge each one. Stages 3 to 5 remove that for agents geotalk runs itself.

## Stage 3: One protocol for running agents

**Goal:** geotalk runs Claude, Codex and Gemini the same way, still talk-only, and records everything they do.

- [ ] **Geotalk's own agent interface:** start a session, send a prompt, stream events (text, tool call, plan, permission request, file change), cancel, finish. Everything above this layer uses only this interface.
- [ ] **ACP connector** behind that interface (JSON-RPC over stdio).
- [ ] Connect one agent first, whichever worked best in the Stage 0 test, then the other two.
- [ ] Every permission request is refused automatically at this stage, which keeps runs talk-only like today.
- [ ] Rooms with agents run by geotalk take turns in a fixed order, generalizing today's A/B alternation.
- [ ] Today's two-agent conversation runs on the new connector. Keep the `claude -p` and `codex exec` adapters as a fallback until the new path has run the same conversation with each agent.
- [ ] The page shows each agent's work live, instead of waiting for the full reply.

**Done when:** a talk-only room runs Claude, Codex and Gemini, and the log has each one's full event stream.

**Decide:** ACP for all three, or a vendor's own interface where its ACP adapter falls short (Codex's app-server, Claude's Agent SDK)? The interface above makes either one a swap, not a rewrite.

## Stage 4: Real work, with your approval

**Goal:** an agent run by geotalk can change code, safely.

- [ ] **Workspaces:** each agent works in its own git worktree of the target project, and geotalk records the commit it started from.
- [ ] **Approvals on the page:** when an agent asks to run a command or change a file, the request shows up on the page. You allow or deny it, and each decision is logged, with your reason if you give one (lifecycle v1, step 9).
- [ ] **Permission presets** per agent: read-only, ask for everything, or allow edits inside its own workspace.
- [ ] **Changes view:** the changed files, and a simple diff against the starting commit.
- [ ] **Bringing changes in:** you merge, take part of it, or discard. Geotalk never merges on its own.
- [ ] **Stop** works in the middle of a command and leaves the workspace as it was at that moment.

**Done when:** one agent finishes a small real task in its workspace, every approval went through the page, and you merged the result.

**Decide:** a worktree per agent, or one writer at a time; where workspaces live; what happens to them after a run.

## Stage 5: Working patterns

**Goal:** agents hand off to each other without you in the middle, inside limits you set.

- [ ] Several agents at once, each in its own workspace.
- [ ] **Patterns as templates:** discussion (today's conversation), hand-off (one builds, another reviews, the first revises), parallel (all do the same task, then compare), and a custom order.
- [ ] **Hand-off rules:** when one agent finishes, its summary and changes go to the room and the next one starts. You can pause at any point and post.
- [ ] **Mixed rooms:** agents run by geotalk and your standalone apps in the same room.
- [ ] **Usage view:** turns, time and reported tokens, per agent and per room.

**Done when:** "Codex builds, Claude reviews, Codex revises" runs from start to finish with nothing from you but approvals.

## Stage 6: Experiment workspace

**Goal:** the original VISION: controlled comparisons with a complete record. Lifecycle v1 is the spec.

- [ ] **Experiment record:** goal, success criteria, and the task spec frozen with its hash (lifecycle v1, steps 1 and 2).
- [ ] **Context record:** what each agent was given, in order, with hashes (steps 3 and 4).
- [ ] **Compare view** with neutral labels, and scoring before you see which agent wrote what (step 8).
- [ ] **Decisions** per item: accepted, modified or rejected, with a reason (step 9).
- [ ] **Freeze:** the run's files become read-only, and the result states what can't be concluded from it (step 10).
- [ ] **Optional direct-API runs** for cleaner experiments, where geotalk sees the whole request. Agent runs stay marked as showing less (rule 4).

**Done when:** one small experiment, such as Geo's planned Pilot 2, runs through every step.

**Can start early:** the record-keeping parts can move ahead of Stage 5 if experiments matter more to you than automation.

## Stage 7: Comfort and reach

Take these as needed, in any order.

- Session list and search across rooms.
- Notifications when an agent needs approval or finishes.
- Attachments (files, images) in messages.
- Opening a geotalk-run session in the agent's own CLI or app. This needs testing for each agent.
- Exporting a room or experiment as Markdown or JSON.
- More agents: any agent that speaks ACP.

---

## Open decisions, by when they're needed

| Needed by | Question |
|---|---|
| Stage 0 | One project, or does the experiment side go to Geo's tooling? |
| Stage 1 | Plain HTML and JavaScript, or a small framework for the page? |
| Stage 3 | ACP for every agent, or vendor interfaces where ACP falls short? |
| Stage 4 | Worktree per agent, or one writer at a time? |
| After Stage 4 | Automation (Stage 5) or experiments (Stage 6) first? |

## What this changes from earlier notes

- **Lifecycle v0 recommended direct API calls first.** This order puts the agents' own programs first, because the goal is now real work through them. Direct API runs move to Stage 6 as an option for cleaner experiments.
- **VISION's open question on edit controls** ("discussion only, separate work copies, or proposed patches") gets a proposed answer in Stage 4: separate work copies, with your approval for each change. The details are still open there.
